import express from "express";
import compression from "compression";
import { createServer as createViteServer } from "vite";
import path from "path";
import multer from "multer";
import { v4 as uuidv4 } from "uuid";
import fs from "fs";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { WebSocketServer, WebSocket } from "ws";
import { createServer } from "http";
import "dotenv/config";
// Azure Blob SDK removido – não mais utilizado (cleanup feito via fetch/SAS)
import pdf from "pdf-parse";
import mammoth from "mammoth";
import { createClient } from "@supabase/supabase-js";
import { createJob, getJob, completeJob } from "./src/services/jobsRepository.js";
import { putObject, getObjectBuffer, deleteObject } from "./src/services/r2Storage.js";
import Stripe from "stripe";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";


// Mapeamento de idiomas para o novo endpoint
const LANGUAGES_MAP: Record<string, string> = {
  "Portuguese": "pt",
  "Japanese": "ja",
  "Chinese": "zh",
  "French": "fr",
  "German": "de",
  "Spanish": "es",
  "Italian": "it",
  "Russian": "ru",
  "Arabic": "ar",
  "Korean": "ko",
  "Hindi": "hi",
  "Turkish": "tr",
  "Dutch": "nl",
  "Indonesian": "id",
  "Vietnamese": "vi",
  "Thai": "th"
};

// Azure configurations (will be used by the server instead of the browser later)
const azureKey = process.env.VITE_AZURE_KEY;
const azureEndpoint = process.env.VITE_AZURE_ENDPOINT;
const azureRegion = process.env.VITE_AZURE_REGION || "brazilsouth";

// Stripe Configuration
const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
const stripe = stripeSecretKey ? new Stripe(stripeSecretKey) : null;

if (!stripe) {
  console.warn("⚠️ AVISO: STRIPE_SECRET_KEY não encontrada no .env. As funcionalidades de pagamento estarão desativadas.");
}

const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";


import os from "os";

// Configuração de pastas (Uso de /tmp em produção para evitar erro de Read-Only File System no Azure)
const isProd = process.env.NODE_ENV === "production";
const UPLOADS_DIR = isProd ? path.join(os.tmpdir(), "lumina-uploads") : path.join(process.cwd(), "uploads");
const OUTPUTS_DIR = isProd ? path.join(os.tmpdir(), "lumina-outputs") : path.join(process.cwd(), "outputs");

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(OUTPUTS_DIR)) fs.mkdirSync(OUTPUTS_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const id = uuidv4();
    const decoded = Buffer.from(file.originalname, "latin1").toString("utf8");
    const safe = (decoded || "arquivo.pdf")
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g, "_")
      .replace(/\.+$/, "")
      .trim() || "arquivo.pdf";
    cb(null, `${id}_${safe}`);
  },
});

const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

// Helper: fetch with timeout
async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = Number(process.env.FETCH_TIMEOUT_MS) || 30000): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(id);
  }
}

// Helper: safe file cleanup
function safeUnlink(filePath: string) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (e) {
    console.warn(`⚠️ Falha ao remover arquivo temporário ${filePath}:`, e);
  }
}

// Supabase Admin Client (para gerenciar quotas)
const supabaseAdmin = createClient(
  process.env.VITE_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY!
);

async function countCharacters(filePath: string, mimetype: string): Promise<number> {
  const fileBuffer = fs.readFileSync(filePath);
  
  if (mimetype === "application/pdf") {
    const data = await pdf(fileBuffer);
    return data.text.replace(/\s+/g, "").length;
  } 
  
  if (mimetype === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const data = await mammoth.extractRawText({ buffer: fileBuffer });
    return data.value.replace(/\s+/g, "").length;
  }

  return 0;
}

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const PORT = Number(process.env.PORT) || 3000;

  // Rastreamento de erros opcional (Sentry). Desativado se SENTRY_DSN nao estiver definido
  // ou se o pacote @sentry/node nao estiver instalado.
  let sentry: any = null;
  if (process.env.SENTRY_DSN) {
    try {
      sentry = await (eval('import("@sentry/node")') as Promise<any>);
      sentry.init({ dsn: process.env.SENTRY_DSN });
      console.log("Sentry backend enabled");
    } catch {
      console.warn("SENTRY_DSN definido, mas @sentry/node nao esta instalado; rastreamento desativado.");
    }
  }


  // CORS restrito: apenas origens conhecidas
  const allowedOrigins = [
    "https://lumina.grupofredes.com",
    "https://lumina-pdf-translator.fly.dev",
    "http://localhost:3000",
    "http://localhost:5173",
  ];
  app.use(
    cors({
      origin: (origin, cb) => {
        // Requisições sem Origin (server-to-server, curl, webhooks) são permitidas
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
    })
  );

  // Rate limiters para rotas críticas (proteção de custo/abuso)
  const translateSyncLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Muitas requisições. Tente novamente em alguns minutos." },
  });
  const statusLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Muitas requisições de status. Tente novamente em breve." },
  });
  const checkoutLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Muitas tentativas de checkout. Tente novamente em alguns minutos." },
  });

  app.use(compression({ level: 6, threshold: 512 }));
  // O webhook da Stripe precisa do corpo bruto para validar a assinatura.
  // Por isso o JSON parser é ignorado nessa rota e o express.raw da rota cuida dela.
  const jsonParser = express.json();
  app.use((req, res, next) => {
    if (req.path === "/api/webhook") return next();
    return jsonParser(req, res, next);
  });

  // WebSocket Server
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Map<string, Set<WebSocket>>();

  // Health check
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // API Routes
  app.post("/api/translate", (req, res) => {
    upload.single("file")(req, res, async (err) => {
      if (err instanceof multer.MulterError) {
        return res.status(400).json({ error: `Upload error: ${err.message}` });
      } else if (err) {
        return res.status(500).json({ error: `Unknown upload error: ${err.message}` });
      }

      const file = req.file;
      const targetLang = req.body.targetLang || "Portuguese";

      if (!file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      const authHeader = req.headers.authorization;
      if (!authHeader) {
        safeUnlink(file.path);
        return res.status(401).json({ error: "Não autenticado" });
      }
      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) {
        safeUnlink(file.path);
        return res.status(401).json({ error: "Sessão inválida" });
      }
      const userId = user.id;

      try {
        const job = await createJob({ user_id: userId, filename: file.filename, target_lang: targetLang });
        const taskId = job.id;

        // Staging no R2 (best-effort)
        try {
          const fileBuffer = fs.readFileSync(file.path);
          await putObject(`${userId}/${taskId}/${file.filename}`, fileBuffer, file.mimetype);
        } catch (r2Err: any) {
          console.warn(`⚠️ R2 staging falhou: ${r2Err?.message || r2Err}`);
        }

        res.json({ taskId, filename: file.filename });
      } catch (e: any) {
        safeUnlink(file.path);
        return res.status(500).json({ error: e?.message || "Falha ao criar job" });
      }
    });
  });

  app.get("/api/status/:id", async (req, res) => {
    try {
      const job = await getJob(req.params.id);
      if (!job) return res.json({ status: "not_found" });

      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });
      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });
      if (job.user_id !== user.id) {
        return res.status(403).json({ error: "Acesso negado" });
      }

      res.json(job);
    } catch (e: any) {
      res.status(500).json({ error: e?.message || "Falha ao consultar job" });
    }
  });

  app.post("/api/complete/:id", async (req, res) => {
    const { outputUrl } = req.body;
    try {
      const job = await getJob(req.params.id);
      if (!job) return res.status(404).json({ error: "Job não encontrado" });

      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });
      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });
      if (job.user_id !== user.id) {
        return res.status(403).json({ error: "Acesso negado" });
      }

      await completeJob(req.params.id, outputUrl);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e?.message || "Falha ao concluir job" });
    }
  });

  // NOVO: Tradução Baseada em Container (Modo Robusto - API v2024-05-01)
  app.post("/api/azure/translate-sync", translateSyncLimiter, upload.single("file"), async (req, res) => {
    console.log("--- Proxy: Iniciando Tradução BATCH (Modo Robusto) ---");
    try {
      const { targetLang } = req.body;
      const file = req.file;
      if (!file) return res.status(400).json({ error: "No file uploaded" });

      if (!azureKey || !azureEndpoint) {
        safeUnlink(file.path);
        return res.status(503).json({ error: "Azure Translator not configured", details: "Defina VITE_AZURE_KEY e VITE_AZURE_ENDPOINT, ou forneça um adaptador de tradução substituto." });
      }
      const inputUrlFull = process.env.VITE_AZURE_STORAGE_INPUT_URL || "";
      const targetUrlFull = process.env.VITE_AZURE_STORAGE_OUTPUT_URL || "";
      if (!inputUrlFull || !targetUrlFull) {
        safeUnlink(file.path);
        return res.status(503).json({ error: "Azure Storage not configured", details: "Defina VITE_AZURE_STORAGE_INPUT_URL e VITE_AZURE_STORAGE_OUTPUT_URL." });
      }

      // 0. Autenticação e Verificação de Quota
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });

      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });

      let { data: profile, error: dbError } = await supabaseAdmin
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .single();

      // Se o perfil não existe (ex.: trigger de cadastro não criou), cria o perfil padrão.
      if (dbError && dbError.code === "PGRST116") {
        const { data: created, error: createError } = await supabaseAdmin
          .from("profiles")
          .insert({
            id: user.id,
            plan_type: "free",
            characters_used: 0,
            quota_limit: 5000,
            files_this_month: 0,
            quota_month: new Date().toISOString().slice(0, 7),
          })
          .select("*")
          .single();
        profile = created;
        dbError = createError;
      }

      if (dbError || !profile) {
        console.error(` > [DEBUG] Perfil não encontrado para o usuário: ${user.id}`);
        console.error(` > [DEBUG] Erro do Banco de Dados:`, dbError);
        console.warn(` > [DICA] Certifique-se de que a SUPABASE_SERVICE_ROLE_KEY está correta no seu arquivo .env.`);
        return res.status(404).json({ 
          error: "Perfil não encontrado", 
          details: dbError?.message || "O usuário existe no Auth mas não tem um registro na tabela profiles." 
        });
      }

      // Reset mensal lazy: compara o mês/ano (UTC) registrado com o mês/ano atual.
      // Créditos avulsos (quota_limit) são preservados; apenas files_this_month e,
      // para o plano gratuito, characters_used são zerados no novo mês.
      const currentMonthUtc = new Date().toISOString().slice(0, 7);
      if (profile.quota_month !== currentMonthUtc) {
        const resetUpdates: Record<string, any> = {
          files_this_month: 0,
          quota_month: currentMonthUtc,
        };
        if (profile.plan_type === "free" || !profile.plan_type) {
          resetUpdates.characters_used = 0;
        }
        const { data: resetProfile } = await supabaseAdmin
          .from("profiles")
          .update(resetUpdates)
          .eq("id", user.id)
          .select("*")
          .single();
        if (resetProfile) {
          profile = resetProfile;
          console.log(`[quota-reset] reset mensal aplicado para ${user.id} (${profile.plan_type})`);
        }
      }

      // Contagem de caracteres
      const charCount = await countCharacters(file.path, file.mimetype);
      console.log(` > Proxy: Arquivo detectado com ${charCount} caracteres.`);

      // Lógica de Proteção de Margem e Quotas Lumina
      const isFreePlan = profile.plan_type === "free" || !profile.plan_type;
      
      // 1. Limite por ARQUIVO (Plano Free: 5000 chars)
      if (isFreePlan && charCount > 5000) {
        safeUnlink(file.path);
        return res.status(403).json({ 
          error: "Limite do Plano Free excedido", 
          details: `O plano gratuito permite arquivos de até 5.000 caracteres. Este arquivo tem ${charCount}. Faça o upgrade para o Plano Professional!` 
        });
      }

      // 2. Limite de FILES por MÊS (Plano Free: 2 arquivos)
      if (isFreePlan && profile.files_this_month >= 2) {
        safeUnlink(file.path);
        return res.status(403).json({ 
          error: "Limite mensal atingido", 
          details: `Você já traduziu o limite de 2 arquivos mensais do plano gratuito. Faça o upgrade para continuar!` 
        });
      }

      // 3. Limite de QUOTA TOTAL (Para planos pagos)
      if (profile.characters_used + charCount > profile.quota_limit) {
        safeUnlink(file.path);
        return res.status(403).json({ 
          error: "Limite de quota atingido", 
          details: `Seu plano atual permite mais ${profile.quota_limit - profile.characters_used} caracteres. Este arquivo requer ${charCount}. Adquira créditos avulsos!` 
        });
      }

      const userId = user.id;
      const taskId = uuidv4().slice(0, 8);
      const targetLangCode = LANGUAGES_MAP[targetLang] || "pt";
      
      // multer decodifica o nome do arquivo como latin1; redecodifica para UTF-8 e remove caracteres inválidos no Azure Blob Storage
      const decodedName = Buffer.from(file.originalname, "latin1").toString("utf8");
      const safeName = (decodedName || "arquivo.pdf")
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g, "_")
        .replace(/\.+$/, "")
        .trim() || "arquivo.pdf";
      const encodedName = encodeURIComponent(safeName);

      const [inputBase, inputSas] = inputUrlFull.split('?');
      const [targetBase, targetSas] = targetUrlFull.split('?');
      
      // Construção de caminhos (Mantendo USER_ID/TASK_ID para compatibilidade com Frontend)
      const blobPath = `${userId}/${taskId}/${encodedName}`;
      const folderPrefix = `${userId}/${taskId}/`;
      const uploadUrl = `${inputBase}/${blobPath}?${inputSas}`;

      // 1. Upload do arquivo para o Storage (Usando a subpasta da tarefa como prefixo)
      console.log(` > Proxy: Uploading to Azure Storage: ${blobPath}`);
      const fileBuffer = fs.readFileSync(file.path);

      // Staging no R2 (best-effort, não bloqueia o fluxo Azure)
      try {
        await putObject(`${userId}/${taskId}/${encodedName}`, fileBuffer, file.mimetype || "application/pdf");
      } catch (r2Err: any) {
        console.warn(`⚠️ R2 staging falhou: ${r2Err?.message || r2Err}`);
      }

      const uploadRes = await fetchWithTimeout(uploadUrl, {
          method: "PUT",
          headers: {
              "x-ms-blob-type": "BlockBlob",
              "x-ms-version": "2024-11-04",
              "Content-Type": file.mimetype || "application/pdf"
          },
          body: fileBuffer
      });

      if (!uploadRes.ok) throw new Error(`Storage Upload Failed: ${uploadRes.status}`);

      // 2. Chamar Tradutor (DOCUMENT TRANSLATION v2024-05-01 - Modo Container + Prefixo)
      const endpoint = `${azureEndpoint.replace(/\/$/, "")}/translator/document/batches?api-version=2024-05-01`;
      
      const payload = {
          inputs: [{
              source: { 
                  sourceUrl: `${inputBase}/?${inputSas}`, // A barra antes do ? é necessária para algumas versões da API
                  filter: { prefix: folderPrefix }
              },
              targets: [{ 
                  targetUrl: `${targetBase}/?${targetSas}`, 
                  language: targetLangCode
              }]

          }]
      };

      console.log(` > Proxy: Iniciando Job no Azure (v2024-05-01)...`);
      
      const response = await fetchWithTimeout(endpoint, {
          method: "POST",
          headers: {
              "Ocp-Apim-Subscription-Key": azureKey,
              "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
      });

      if (response.status !== 202) {
          const errorData = await response.text();
          throw new Error(`Azure Batch Error: ${response.status} - ${errorData}`);
      }

      const operationLocation = response.headers.get("operation-location");
      res.json({ operationLocation, taskId, userId });

      // Auto-cleanup do arquivo local (o do storage fica por 30 min conforme planejado antes)
      safeUnlink(file.path);

      // Limpeza best-effort no R2
      try {
        await deleteObject(`${userId}/${taskId}/${encodedName}`);
      } catch (r2Err: any) {
        console.warn(`⚠️ R2 cleanup falhou: ${r2Err?.message || r2Err}`);
      }

      // Nota: limpeza do storage de origem passa a ser feita pelo provedor (R2/Azure) ou manualmente.

      // 3. Atualizar quota no Supabase após sucesso no disparo
      await supabaseAdmin.rpc('increment_chars', { 
        user_id: userId, 
        amount: charCount 
      });

      // 4. Incrementar contador de arquivos para plano Free
      if (isFreePlan) {
        await supabaseAdmin
          .from('profiles')
          .update({ files_this_month: (profile.files_this_month || 0) + 1 })
          .eq('id', userId);
      }

    } catch (error: any) {
      console.error(` > Erro Crítico no Proxy: ${error.message}`);
      res.status(500).json({ error: error.message });
    }
  });


  // Azure Translator Proxy Routes (Original Batch - Keep for legacy/status check)

  app.post("/api/azure/translate", async (req, res) => {
    // Redireciona para o novo endpoint robusto interno
    console.log("--- Proxy: Redirecionando Tradução Legada ---");
    res.status(400).json({ error: "Use /api/azure/translate-sync for robust document translation" });
  });


  app.get("/api/azure/status", statusLimiter, async (req, res) => {
    try {
      if (!azureKey) {
        return res.status(503).json({ error: "Azure Translator not configured", details: "Defina VITE_AZURE_KEY." });
      }
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });
      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });

      const operationLocation = req.query.url as string;
      if (!operationLocation) return res.status(400).json({ error: "Missing operationLocation" });
      const allowedStatusPrefix = `${(azureEndpoint || "").replace(/\/$/, "")}/translator/document/batches/`;
      if (!operationLocation.startsWith(allowedStatusPrefix)) {
        return res.status(400).json({ error: "URL de operação inválida" });
      }
      
      console.log(`--- Proxy: Verificando Status ---`);
      const response = await fetchWithTimeout(operationLocation, {
        headers: { 
          "Ocp-Apim-Subscription-Key": azureKey,
          "Ocp-Apim-Subscription-Region": azureRegion
        }
      });
      
      const data = await response.json();
      console.log(` > Status Atual: ${data.status}`);
      
      if (data.status === "Failed" || data.status === "ValidationFailed") {
        console.error(` > ❌ Erro Detalhado: ${JSON.stringify(data.error || data.summary || data, null, 2)}`);
      }
      
      res.json(data);
    } catch (error: any) {
      console.error(` > Erro no Status Proxy: ${error.message}`);
      res.status(500).json({ error: error.message });
    }
  });

  // Rota de Diagnóstico: Ver o que a Azure está respondendo de verdade
  app.get("/api/debug/storage", requireAdmin, async (req, res) => {
    try {
      const outputUrl = process.env.VITE_AZURE_STORAGE_OUTPUT_URL || "";
      if (!outputUrl) return res.json({ error: "Variável VITE_AZURE_STORAGE_OUTPUT_URL não definida" });
      
      const [baseUrl, sas] = outputUrl.split('?');
      const listUrl = `${baseUrl}?restype=container&comp=list&${sas}`;
      
      const response = await fetchWithTimeout(listUrl);
      const xml = await response.text();
      
      res.json({
        status: response.status,
        statusText: response.statusText,
        baseUrl: baseUrl,
        xmlPreview: xml.slice(0, 500),
        fullXml: xml
      });
    } catch (err: any) {
      res.json({ error: err.message });
    }
  });

  app.get("/api/azure/list-outputs", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });

      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });

            const outputUrl = process.env.VITE_AZURE_STORAGE_OUTPUT_URL || "";
      if (!outputUrl) {
        return res.json({ files: [], error: "Variável VITE_AZURE_STORAGE_OUTPUT_URL não definida" });
      }
      const [baseUrl, sas] = outputUrl.split('?');
      const listUrl = `${baseUrl}?restype=container&comp=list&prefix=${user.id}/&${sas}`;
      
      console.log(`--- Proxy: Sincronizando com Azure Storage para usuário ${user.id} ---`);
      const response = await fetchWithTimeout(listUrl);
      
      if (!response.ok) {
        console.error(` > Erro Azure (${response.status}): ${response.statusText}`);
        return res.json({ files: [], error: `Azure error ${response.status}` });
      }

      const xml = await response.text();
      
      // Regex mais resiliente para capturar nomes capturando case-insensitive e espaços
      const files = xml.match(/<Name>(.*?)<\/Name>/gi) || [];
      const fileNames = files.map(f => f.replace(/<Name>|<\/Name>/gi, ''));
      
      console.log(` > Sincronização concluída. ${fileNames.length} blobs encontrados para o usuário.`);
      res.json({ files: fileNames });
    } catch (error: any) {
      console.error(` > Erro Crítico na Listagem: ${error.message}`);
      res.status(500).json({ error: error.message });
    }
  });

  // --- STRIPE ENDPOINTS ---

  app.post("/api/create-checkout-session", checkoutLimiter, async (req, res) => {
    try {
      if (!stripe) {
        return res.status(500).json({ error: "Stripe não está configurado no servidor. Verifique o seu .env." });
      }
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });
      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });

      const { priceId } = req.body;
      if (!priceId) {
        return res.status(400).json({ error: "Price ID é obrigatório" });
      }

      // O plano é definido pelo priceId no servidor, nunca pelo corpo da requisição
      const PRICE_DEFAULTS: Record<string, string> = {
        professional: process.env.VITE_STRIPE_PRICE_PROFESSIONAL || "price_1TMyrdJRF8C7GtHgIzYhEozI",
        elite: process.env.VITE_STRIPE_PRICE_ELITE || "price_1TMywcJRF8C7GtHgF2ZenDAt",
        business: process.env.VITE_STRIPE_PRICE_BUSINESS || "price_1TMz3MJRF8C7GtHgySmEMtow",
        credits: process.env.VITE_STRIPE_PRICE_CREDITS || "price_1TMzA3JRF8C7GtHglVvSfuDs",
      };
      const planType = Object.keys(PRICE_DEFAULTS).find(k => PRICE_DEFAULTS[k] === priceId);
      if (!planType) {
        return res.status(400).json({ error: "Price ID inválido" });
      }
      const userId = user.id;

      const session = await stripe.checkout.sessions.create({
        line_items: [{ price: priceId, quantity: 1 }],
        mode: "payment", // Alterado para aceitar preços únicos (One-time) em vez de assinaturas
        success_url: `${req.headers.origin}/?success=true&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${req.headers.origin}/?canceled=true`,
        metadata: {
          userId,
          planType, // 'professional', 'elite', 'business' ou 'credits'
        },
      });

      res.json({ url: session.url });
    } catch (error: any) {
      console.error("Erro ao criar sessão de checkout:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    if (!stripe) return res.status(500).send("Stripe não configurado");
    const sig = req.headers["stripe-signature"]!;
    let event;

    try {
      event = stripe.webhooks.constructEvent(req.body, sig, WEBHOOK_SECRET);
    } catch (err: any) {
      console.error(`Webhook Error: ${err.message}`);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      const { userId, planType } = session.metadata!;
      
      console.log(`✅ Pagamento confirmado para usuário ${userId} - Plano: ${planType}`);

      // Mapeamento de Quotas baseadas no Manual de Monetização
      const QUOTAS: Record<string, number> = {
        'professional': 400000,
        'elite': 850000,
        'business': 1800000,
        'credits': 50000, // Bloco de 50k
      };

      const charIncrement = QUOTAS[planType] || 0;

      if (planType === "credits") {
        // Apenas adiciona à quota existente
        await supabaseAdmin.rpc('increment_quota_limit', { 
          user_id: userId, 
          amount: charIncrement 
        });
      } else {
        console.log(` > Aplicando atualização de plano: ${planType} para o limite ${charIncrement}`);
        const { error: updateError } = await supabaseAdmin
          .from("profiles")
          .update({ 
            plan_type: planType, 
            quota_limit: charIncrement,
            characters_used: 0, 
            files_this_month: 0
          })
          .eq("id", userId);

        if (updateError) {
          console.error(` ❌ Erro ao atualizar perfil no Supabase:`, updateError);
        } else {
          console.log(` ✨ Perfil atualizado com sucesso no banco de dados.`);
        }
      }
    }

    res.json({ received: true });
  });

  // PROXY DE DOWNLOAD: O "Detetive" - Busca o arquivo real listando os blobs da Azure
  app.get("/api/download/:userId/:taskId/:filename", async (req, res) => {
        try {
      const { userId, taskId, filename } = req.params;

      // Somente o dono do arquivo pode baixar
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });
      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });
      if (user.id !== userId) return res.status(403).json({ error: "Acesso negado" });
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) return res.status(400).json({ error: "Tarefa inválida" });

      const decodedFilename = decodeURIComponent(filename);
      const r2Key = `${userId}/${taskId}/${decodedFilename}`;

      let arrayBuffer: ArrayBuffer;
      let cleanFilename = decodedFilename;
      let contentType = "application/octet-stream";
      let usedR2 = false;

      // Tentar R2 primeiro
      try {
        const r2Buffer = await getObjectBuffer(r2Key);
        arrayBuffer = r2Buffer.buffer.slice(r2Buffer.byteOffset, r2Buffer.byteOffset + r2Buffer.byteLength) as ArrayBuffer;
        usedR2 = true;
        if (decodedFilename.toLowerCase().endsWith('.pdf')) contentType = 'application/pdf';
        console.log(` ✅ [DOWNLOAD] Arquivo localizado no R2: ${r2Key}`);
      } catch (r2Err: any) {
        console.warn(`⚠️ R2 download falhou, tentando Azure: ${r2Err?.message || r2Err}`);
      }

      const outputUrlFull = process.env.VITE_AZURE_STORAGE_OUTPUT_URL || "";
      const shortTaskId = taskId.slice(0, 8);

      if (!usedR2) {
        if (!outputUrlFull) throw new Error("Configuração de storage ausente.");
        const [baseUrl, sas] = outputUrlFull.split('?');

        console.log(` > [DOWNLOAD PROXY] Buscando arquivo para User: ${userId}, Task: ${taskId}`);

        // 1. Listar apenas blobs que começam com o prefixo da tarefa para performance e segurança
        const listUrl = `${baseUrl}?restype=container&comp=list&prefix=${userId}/${taskId}/&${sas}`;

        const listResponse = await fetchWithTimeout(listUrl);
        if (!listResponse.ok) throw new Error(`Erro ao listar Azure: ${listResponse.status}`);

        const xml = await listResponse.text();
        const blobs = xml.match(/<Name>(.*?)<\/Name>/gi) || [];
        const blobNames = blobs.map(f => f.replace(/<Name>|<\/Name>/gi, ''));

        // 2. Procurar o melhor match dentro da pasta da tarefa
        let realBlobName = blobNames.find(name => {
          const n = name.toLowerCase();
          return n.includes(decodedFilename.toLowerCase());
        });

        // Se não achar com o nome exato, tentar o taskId (caso a Azure mude o nome)
        if (!realBlobName) {
          realBlobName = blobNames.find(name => name.includes(taskId) || name.includes(shortTaskId));
        }

        if (!realBlobName) {
          console.error(` > [DOWNLOAD PROXY] Arquivo não encontrado no prefixo ${userId}/${taskId}/`);
          throw new Error("Arquivo não encontrado no Storage.");
        }

        console.log(` ✅ [DOWNLOAD PROXY] Arquivo localizado: ${realBlobName}`);

        // 3. Fazer o download do arquivo real encontrado
        const downloadUrl = `${baseUrl}/${encodeURIComponent(realBlobName).replace(/%2F/g, '/') }?${sas}`;
        const downloadResponse = await fetchWithTimeout(downloadUrl);

        if (!downloadResponse.ok) throw new Error(`Erro ao baixar blob da Azure: ${downloadResponse.status}`);

        contentType = downloadResponse.headers.get("Content-Type") || "application/octet-stream";
        cleanFilename = realBlobName.split('/').pop() || decodedFilename;
        arrayBuffer = await downloadResponse.arrayBuffer();
      }

      // Cabeçalhos robustos para Mobile (RFC 5987) e Cache Control
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");

      // Suporte a caracteres especiais no nome do arquivo (importante para smartphones)
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(cleanFilename)}"; filename*=UTF-8''${encodeURIComponent(cleanFilename)}`);

      // placeholder to skip original headers

      // --- INÍCIO DA LÓGICA DE MARCA D'ÁGUA ---
      if (cleanFilename.toLowerCase().endsWith('.pdf')) {
        try {
          const { data: profile } = await supabaseAdmin
            .from("profiles")
            .select("plan_type")
            .eq("id", userId)
            .single();

          const isFreePlan = !profile || profile.plan_type === "free";

          if (isFreePlan) {
            console.log(` > [WATERMARK] Aplicando marca d'água no PDF para o usuário Free: ${userId}`);
            const pdfDoc = await PDFDocument.load(arrayBuffer);
            const pages = pdfDoc.getPages();
            const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
            
            for (const page of pages) {
              const { width, height } = page.getSize();
              const text = "Lumina PDF Translator";
              const textSize = 10;
              const textWidth = font.widthOfTextAtSize(text, textSize);
              
              page.drawText(text, {
                x: (width - textWidth) / 2,
                y: 15,
                size: textSize,
                font: font,
                color: rgb(0.5, 0.5, 0.5), // Cinza
                opacity: 0.5
              });
            }
                        const pdfBytes = await pdfDoc.save();
            arrayBuffer = new Uint8Array(pdfBytes).buffer; // Usa o novo ArrayBuffer
          }
        } catch (watermarkError: any) {
          console.error(` > [ERRO WATERMARK] Falha ao aplicar marca d'água: ${watermarkError.message}`);
          // Em caso de erro na marca d'água, ignora e entrega o original para não quebrar o download
        }
      }
      // --- FIM DA LÓGICA DE MARCA D'ÁGUA ---

      res.send(Buffer.from(arrayBuffer));
      
    } catch (error: any) {
      console.error(` > [DOWNLOAD PROXY] Erro Final: ${error.message}`);
      res.status(404).json({ error: error.message });
    }
  });

  // --- ADMIN ROUTES ---

  async function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ error: "Não autenticado" });

      const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return res.status(401).json({ error: "Sessão inválida" });

      const { data: profile } = await supabaseAdmin
        .from("profiles")
        .select("is_admin")
        .eq("id", user.id)
        .single();

      if (!profile?.is_admin) return res.status(403).json({ error: "Acesso negado" });

      (req as any).userId = user.id;
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }

  app.get("/api/admin/users", requireAdmin, async (req, res) => {
    try {
      const { data: { users }, error: listError } = await supabaseAdmin.auth.admin.listUsers();
      if (listError) throw listError;

      const { data: profiles, error: profilesError } = await supabaseAdmin
        .from("profiles")
        .select("*");

      if (profilesError) throw profilesError;

      const profileMap = new Map(profiles?.map(p => [p.id, p]) || []);

      const result = users.map(u => ({
        id: u.id,
        email: u.email,
        created_at: u.created_at,
        last_sign_in_at: u.last_sign_in_at,
        profile: profileMap.get(u.id) || null
      }));

      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/admin/users/:id", requireAdmin, async (req, res) => {
    try {
      const { id } = req.params;
      const { plan_type, quota_limit, characters_used, files_this_month, is_admin } = req.body;

      const updates: Record<string, any> = {};
      if (plan_type !== undefined) updates.plan_type = plan_type;
      if (quota_limit !== undefined) updates.quota_limit = quota_limit;
      if (characters_used !== undefined) updates.characters_used = characters_used;
      if (files_this_month !== undefined) updates.files_this_month = files_this_month;
      if (is_admin !== undefined) updates.is_admin = is_admin;

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ error: "Nenhum campo para atualizar" });
      }

      const { error } = await supabaseAdmin
        .from("profiles")
        .update(updates)
        .eq("id", id);

      if (error) throw error;

      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Vite middleware (Habilitado apenas em desenvolvimento)
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath, {
      maxAge: '1y',
      etag: true,
      lastModified: true,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html') || filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest') || filePath.endsWith('registerSW.js')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.match(/\.(js|css|woff|woff2)$/)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (filePath.match(/\.(png|jpg|jpeg|gif|ico|svg|webp)$/)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000');
        }
      }
    }));
    app.get("*", (req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // WebSocket Upgrade Handling
  httpServer.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url!, `http://${request.headers.host}`);
    const taskIdMatch = url.pathname.match(/\/ws\/(.+)/);

    if (taskIdMatch) {
      const taskId = taskIdMatch[1];
      wss.handleUpgrade(request, socket, head, (ws) => {
        if (!clients.has(taskId)) clients.set(taskId, new Set());
        clients.get(taskId)!.add(ws);

        ws.on("message", async (data) => {
          // Broadcast progress messages for this task
          const message = data.toString();
          const parsed = JSON.parse(message);
          
          // Validate job existence (best-effort, progress not persisted in DB schema)
          try {
            await getJob(taskId);
          } catch (e: any) {
            console.warn(`⚠️ Job ${taskId} não encontrado no repositório: ${e?.message || e}`);
          }

          // Send to all clients watching this task
          clients.get(taskId)?.forEach((client) => {
            if (client.readyState === WebSocket.OPEN) {
              client.send(message);
            }
          });
        });

        ws.on("close", () => {
          clients.get(taskId)?.delete(ws);
          if (clients.get(taskId)?.size === 0) clients.delete(taskId);
        });
      });
    } else {
      socket.destroy();
    }
  });

  // Error handler opcional (rastreamento)
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (sentry) {
      try { sentry.captureException(err); } catch { /* ignore */ }
    }
    res.status(500).json({ error: "Internal server error" });
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

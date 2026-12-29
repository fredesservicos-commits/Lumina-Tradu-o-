import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.VITE_SUPABASE_URL || "https://mdnrexpgdmdshuftwvhr.supabase.co";
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

export const supabase = createClient(supabaseUrl, supabaseServiceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

// Job status enum
export type JobStatus = "processing" | "completed" | "failed";

export interface TranslationJob {
  id: string;
  user_id: string;
  filename: string;
  target_lang: string;
  status: JobStatus;
  result_url?: string;
  pdf_output_path?: string;
  created_at: string;
  updated_at: string;
}

export async function createJob(data: { user_id: string; filename: string; target_lang?: string }): Promise<TranslationJob> {
  const { data: job, error } = await supabase
    .from("translation_jobs")
    .insert([data])
    .select()
    .single();

  if (error) throw error;
  return job;
}

export async function getJob(id: string): Promise<TranslationJob | null> {
  const { data, error } = await supabase.from("translation_jobs").select("*").eq("id", id).single();

  if (error && error.code !== "PGRST116") throw error;
  return data || null;
}

export async function updateJob(id: string, updates: { status?: TranslationJob["status"]; result_url?: string; pdf_output_path?: string }): Promise<TranslationJob> {
  const { data, error } = await supabase.from("translation_jobs").update(updates).eq("id", id).select().single();

  if (error) throw error;
  return data;
}

export async function listJobsByUser(userId: string): Promise<TranslationJob[]> {
  const { data, error } = await supabase.from("translation_jobs").select("*").eq("user_id", userId).order("created_at", { ascending: false });

  if (error) throw error;
  return data || [];
}

export async function completeJob(id: string, resultUrl: string, pdfOutputPath?: string): Promise<TranslationJob> {
  return updateJob(id, { status: "completed", result_url: resultUrl, pdf_output_path: pdfOutputPath });
}
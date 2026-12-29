import { createClient } from "@supabase/supabase-js";
const supabaseUrl = process.env.VITE_SUPABASE_URL || "https://mdnrexpgdmdshuftwvhr.supabase.co";
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
export const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
});
export async function createJob(data) {
    const { data: job, error } = await supabase
        .from("translation_jobs")
        .insert([data])
        .select()
        .single();
    if (error)
        throw error;
    return job;
}
export async function getJob(id) {
    const { data, error } = await supabase.from("translation_jobs").select("*").eq("id", id).single();
    if (error && error.code !== "PGRST116")
        throw error;
    return data || null;
}
export async function updateJob(id, updates) {
    const { data, error } = await supabase.from("translation_jobs").update(updates).eq("id", id).select().single();
    if (error)
        throw error;
    return data;
}
export async function listJobsByUser(userId) {
    const { data, error } = await supabase.from("translation_jobs").select("*").eq("user_id", userId).order("created_at", { ascending: false });
    if (error)
        throw error;
    return data || [];
}
export async function completeJob(id, resultUrl, pdfOutputPath) {
    return updateJob(id, { status: "completed", result_url: resultUrl, pdf_output_path: pdfOutputPath });
}

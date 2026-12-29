import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://mdnrexpgdmdshuftwvhr.supabase.co';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1kbnJleHBnZG1kc2h1ZnR3dmhyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg0ODI1MzcsImV4cCI6MjExNDA1ODUzN30.6JL28W-xORz43gjYW99EFXAYZKTgf-ikVfti5fohpOc';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

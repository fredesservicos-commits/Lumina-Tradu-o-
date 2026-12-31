const baseUrl = (process.env.BASE_URL || "https://lumina.grupofredes.com").replace(/\/$/, "");

async function check(name, path, expected) {
  const res = await fetch(baseUrl + path, { redirect: "manual" });
  const ok = expected.includes(res.status);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${res.status}`);
  return ok;
}

let allOk = true;

// Health check
allOk = (await check("healthz", "/healthz", [200])) && allOk;

// Protected routes without auth must reject
allOk = (await check("debug storage without auth", "/api/debug/storage", [401, 403])) && allOk;
allOk = (await check("admin users without auth", "/api/admin/users", [401, 403])) && allOk;

if (!allOk) {
  console.error("Smoke test failed");
  process.exit(1);
}
console.log("Smoke test passed");

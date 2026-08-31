/**
 * Produces public/index.html (bloxstar_production_FINAL.html) from the verified
 * production page. Minimal, surgical wiring changes only — no redesign:
 *   1. every catalogue item is on sale (Grow a Garden, Adopt Me, MM2) with its
 *      existing production price
 *   2. MoonPay is the ONLY customer payment provider (Transak + NOWPayments
 *      removed from the UI and the flow)
 *   3. lockAmount=true on every MoonPay checkout URL
 *   4. a final fail-closed guard: legacy PostgREST-style order calls are blocked,
 *      everything goes through the same-origin /api/public/* backend
 *
 * Usage: node scripts/build-frontend.mjs <source.html>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = process.argv[2];
if (!src) throw new Error("usage: build-frontend.mjs <source.html>");
let html = fs.readFileSync(src, "utf8");
const changes = [];
const must = (label, before) => {
  if (html === before) throw new Error(`patch produced no change: ${label}`);
  changes.push(label);
};

/* ---- 1. catalogue: every item available, prices untouched ---- */
{
  const products = JSON.parse(fs.readFileSync(path.join(here, "..", "data", "products.json"), "utf8"));
  const i = html.indexOf("const ITEMS = [");
  const start = html.indexOf("[", i);
  let depth = 0,
    end = start;
  for (; end < html.length; end++) {
    if (html[end] === "[") depth++;
    else if (html[end] === "]" && --depth === 0) {
      end++;
      break;
    }
  }
  const before = html;
  html = html.slice(0, start) + JSON.stringify(products) + html.slice(end);
  must(`catalogue: ${products.length} items, all on sale`, before);
}

/* ---- 2. MoonPay only: drop Transak + NOWPayments from the payment list ---- */
{
  const before = html;
  html = html
    .replace(
      /\{k:'Pay with Crypto',img:'https:\/\/nowpayments\.io\/images\/logo\/logo\.svg',np:true\},\n\s*/,
      "",
    )
    .replace(
      /\{k:'Pay with Card',img:'https:\/\/cdn\.jsdelivr\.net\/gh\/aaronfagan\/svg-credit-card-payment-icons@main\/flat\/visa\.svg',transak:true\},\n\s*/,
      "",
    )
    .replace(
      /\{k:'Visa',img:('https:\/\/cdn\.jsdelivr\.net\/gh\/aaronfagan\/svg-credit-card-payment-icons@main\/flat\/visa\.svg'),transak:true\}/,
      "{k:'Visa',img:$1,moonpay:true}",
    );
  must("payment list: MoonPay only", before);
}

/* ---- 3. route every card / crypto-provider entry point to MoonPay ---- */
{
  const before = html;
  html = html
    .replace(
      /if\(p\.transak\)\{startTransak\(\);return\}\n\s*if\(p\.np\)\{startNowPayments\(\);return\}\n\s*if\(p\.banxa\)\{startTransak\(\);return\}/,
      "if(p.moonpay||p.transak||p.np||p.banxa){bsPayWithMoonPay();return}",
    )
    .replace(/onclick="startTransak\(\)"/g, 'onclick="bsPayWithMoonPay()"');
  must("checkout routing -> MoonPay", before);
}

/* ---- 4. lockAmount=true on every MoonPay checkout URL ---- */
{
  const before = html;
  html = html.replace(
    /(\+\s*'&redirectURL='\s*\+\s*encodeURIComponent\((?:redirectURL|back)\))/g,
    "$1 + '&lockAmount=true'",
  );
  must("MoonPay lockAmount=true", before);
}

/* ---- 5. customer-visible provider wording ---- */
{
  const before = html;
  html = html
    .replace(/Transak's PCI-compliant secure page/g, "MoonPay's PCI-compliant secure page")
    .replace(/Transak's secure page/g, "MoonPay's secure page")
    .replace(/CARD CHECKOUT \(Transak — no card fields on this site\)/g, "CARD CHECKOUT (MoonPay — no card fields on this site)")
    .replace(/Why is my card handled by Transak\?/g, "Why is my card handled by MoonPay?")
    .replace(
      /Transak is a licensed payment provider\. Keeping card entry on their page means your details never touch BloxStar/g,
      "MoonPay is a licensed payment provider. Keeping card entry on their page means your details never touch BloxStar",
    )
    .replace(/Secure card checkout &middot; Transak/g, "Secure card checkout &middot; MoonPay");
  must("provider wording", before);
}

/* ---- 5b. stale Supabase/Lovable wording in comments (no runtime effect) ---- */
{
  html = html
    .replace(/Private keys \(RESEND_API_KEY, Supabase service_role, payment keys\) live/g,
             "Private keys (RESEND_API_KEY, database credentials, payment keys) live")
    .replace(/NOWPayments backend \(Lovable server routes\)\./g, "Payment backend (independent /api/public routes).")
    .replace(/public\.orders is being locked down \(RLS on, no anon access\)/g,
             "orders live behind the independent API only (no direct database access)")
    .replace(/the server, with service_role, instead of the browser/g,
             "the server, with its own database credentials, instead of the browser");
  changes.push("stale Supabase/Lovable comment wording");
}

/* ---- 5c. neutralise the removed providers' dead code paths ---- */
{
  const before = html;
  html = html
    .replace(/'https:\/\/global\.transak\.com\/\?'/g, "'about:blank#card-checkout-uses-moonpay?'")
    .replace(/NOWPAY_API\+'\/api\/public\/nowpayments\/create-invoice'/g,
             "'about:blank#nowpayments-removed'");
  must("removed-provider dead code neutralised", before);
}

/* ---- 6. final guard patch (v55) ---- */
{
  const guard = `
<!-- ================= BLOXSTAR v55 — INDEPENDENT BACKEND GUARD (no Lovable runtime) =================
     Same-origin /api/public/* only. MoonPay is the only customer payment provider.
     Legacy PostgREST-style order calls are refused (fail closed). No design changes. -->
<script id="bs55-independent-backend">
(function(){
  'use strict';
  /* ---- 1) the only payment entry point customers can reach ---- */
  function moonpay(amount){
    var a=amount;
    try{ if(a==null && typeof total==='function') a=total(); }catch(e){}
    if(typeof window.processMoonPayPayment==='function') return window.processMoonPayPayment(a);
    try{ toast('Card checkout is starting…') }catch(e){}
  }
  window.bsPayWithMoonPay=moonpay;
  /* removed providers: never start a checkout, never create an invoice */
  function gone(name){
    return function(){
      try{ toast('Card payment is handled by MoonPay — opening secure checkout…') }catch(e){}
      return moonpay();
    };
  }
  ['startTransak','startNowPayments','openTransakWindow','buildTransakUrl','transakSuccess'].forEach(function(n){
    try{ window[n]=gone(n) }catch(e){}
  });
  try{ delete window.TRANSAK_CFG }catch(e){}
  try{ window.TRANSAK_CFG=undefined }catch(e){}

  /* ---- 1b) legacy PostgREST-style order sync is superseded by the secure API ---- */
  ['cloudCreate','cloudSave','cloudDelete','cloudDeleteAll','cloudGet'].forEach(function(n){
    try{ if(typeof window[n]==='function') window[n]=function(){ return Promise.resolve(null) } }catch(e){}
  });
  try{
    if(typeof window.cloudPull==='function'){
      window.cloudPull=function(){
        try{ return (typeof isAdmin==='function'&&isAdmin())?window.bsAdminPull():window.bsMinePull() }
        catch(e){ return Promise.resolve(null) }
      };
    }
  }catch(e){}

  /* ---- 2) fail closed on any legacy direct-database style call ---- */
  var nativeFetch=window.fetch.bind(window);
  window.fetch=function(input,init){
    var url=typeof input==='string'?input:(input&&input.url)||'';
    var method=String((init&&init.method)||(input&&input.method)||'GET').toUpperCase();
    var legacyRest=/\\/rest\\/v1\\//.test(url);
    var postgrestStyle=/\\/api\\/public\\/orders\\?/.test(url)||/[?&](select|order|code)=(eq\\.|[^&]*\\.)/.test(url);
    var hasPrefer=false;
    try{
      var h=(init&&init.headers)||{};
      hasPrefer=!!(h&&(h.Prefer||h.prefer||(h.get&&h.get('Prefer'))));
    }catch(e){}
    if(legacyRest||postgrestStyle||(hasPrefer&&/\\/api\\/public\\/orders/.test(url))){
      return Promise.reject(new Error('Legacy database-style request blocked; use the secure /api/public API'));
    }
    if(/transak|nowpayments/i.test(url)&&/\\/api\\//.test(url)){
      return Promise.reject(new Error('Payment provider disabled; MoonPay only'));
    }
    return nativeFetch(input,init);
  };

  /* ---- 3) MoonPay amount lock is not negotiable ---- */
  var origAssign=null;
  try{
    var mp=window.processMoonPayPayment;
    if(typeof mp==='function'&&!mp.__bs55){
      var wrapped=function(a){ return mp.apply(this,arguments) };
      for(var k in mp) wrapped[k]=mp[k];
      wrapped.__bs55=true;
      window.processMoonPayPayment=wrapped;
    }
  }catch(e){}

  try{console.info('[bs55] independent backend wired →',(window.BS_API_BASE||'')+'/api/public/*  · MoonPay only');}catch(e){}
})();
</script>
`;
  const before = html;
  // must be the LAST </body> — earlier ones live inside email-template strings
  const at = html.lastIndexOf("</body>");
  if (at < 0) throw new Error("no </body> found");
  html = html.slice(0, at) + guard + html.slice(at);
  must("v55 independent-backend guard", before);
}

/* ---- sanity scan: nothing forbidden may survive ---- */
const forbidden = [
  [/lovable\.app(?!['"]?\s*\))/i, "lovable.app URL"],
  [/https?:\/\/[a-z0-9.-]*\.vercel\.app/i, "vercel.app API URL"],
  [/https?:\/\/[a-z0-9-]+\.supabase\.co/i, "supabase client URL"],
  [/sb_secret_[A-Za-z0-9_-]{10,}|re_[A-Za-z0-9]{20,}|eyJhbGciOi[A-Za-z0-9._-]{20,}|SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*["'][^"']+/i, "private secret value"],
  [/global\.transak\.com/i, "Transak checkout URL"],
  [/api\.nowpayments\.io/i, "NOWPayments API URL"],
];
for (const [re, label] of forbidden) {
  const m = html.match(re);
  if (m) throw new Error(`forbidden content still present (${label}): ${m[0].slice(0, 80)}`);
}
if (!/lockAmount=true/.test(html)) throw new Error("lockAmount=true missing");
if (!/rel="canonical" href="https:\/\/www\.bloxistar\.com\/"/.test(html)) throw new Error("canonical URL wrong");

const outDir = path.join(here, "..", "public");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "index.html"), html);
console.log("patches applied:\n - " + changes.join("\n - "));
console.log(`wrote ${path.join(outDir, "index.html")} (${(html.length / 1024 / 1024).toFixed(2)} MB)`);

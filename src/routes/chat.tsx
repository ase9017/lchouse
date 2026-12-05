import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ArrowRight, Bot, Loader2, Minus, Plus, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { askAssistant } from "@/lib/chat.functions";
import { AVAILABILITY_LABELS, CONTACT, nf, type Product } from "@/lib/brand";
import { catalogQuery } from "@/lib/catalog.functions";
import { productImage } from "@/lib/product-images";
import { cleanCart, customerSchema, quoteSchema } from "@/lib/quote";
import { submitQuote } from "@/lib/quotes.functions";

export const Route = createFileRoute("/chat")({
  loader: ({ context }) => context.queryClient.ensureQueryData(catalogQuery),
  head: () => ({
    meta: [
      { title: "المساعد | لايت كرنت هاوس" },
      { name: "description", content: "اسأل المساعد عن كاميرات المراقبة والشبكات والإكسسوارات، وسجّل طلب عرض سعر من نفس المحادثة." },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "لايت كرنت هاوس" },
    ],
  }),
  component: ChatPage,
});

type Entry = { id: number; role: "user" | "assistant"; text: string; products?: Product[]; local?: boolean };
type Flow = { step: "name" | "phone" | "notes" | "confirm"; name: string; phone: string; notes: string };
type Chip = { label: string; run: () => void };

const GREETING = "أهلاً بيك في لايت كرنت هاوس! 💡\nاسألني عن أي منتج، أو قولّي محتاج إيه وأنا أرشحلك. وتقدر تسجّل طلب عرض سعر من هنا.";
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const normalizePhone = (s: string) => s.replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d))).replace(/[\s-]/g, "");

function ChatPage() {
  const { data: catalog } = useSuspenseQuery(catalogQuery);
  const byId = useMemo(() => Object.fromEntries(catalog.products.map((p) => [p.id, p])) as Record<string, Product>, [catalog.products]);
  const [log, setLog] = useState<Entry[]>([{ id: 0, role: "assistant", text: GREETING, local: true }]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [cartReady, setCartReady] = useState(false);
  const nextId = useRef(1);
  const requestKey = useRef("");
  const endRef = useRef<HTMLDivElement>(null);
  const ask = useServerFn(askAssistant);
  const save = useServerFn(submitQuote);

  // Same localStorage cart as the main storefront, so items added here show up there and vice versa.
  useEffect(() => {
    try { setCart(cleanCart(JSON.parse(localStorage.getItem("lch-cart") || "{}"), new Set(Object.keys(byId)))); } catch { /* ignore corrupt cart */ }
    setCartReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restore the saved cart once on mount
  }, []);
  useEffect(() => { if (cartReady) { try { localStorage.setItem("lch-cart", JSON.stringify(cart)); } catch { /* storage unavailable */ } } }, [cart, cartReady]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [log, busy, flow]);

  const ids = Object.keys(cart).filter((id) => byId[id]);
  const count = ids.reduce((s, id) => s + (cart[id] ?? 0), 0);

  const push = (...entries: Omit<Entry, "id">[]) => setLog((l) => [...l, ...entries.map((e) => ({ ...e, id: nextId.current++ }))]);
  const say = (text: string) => push({ role: "assistant", text, local: true });
  const userLocal = (text: string) => push({ role: "user", text, local: true });
  const add = (id: string, delta: number) => setCart((c) => {
    if (!byId[id] || (!c[id] && Object.keys(c).length >= 100)) return c;
    const n = { ...c, [id]: Math.min(999, (c[id] ?? 0) + delta) };
    if ((n[id] ?? 0) <= 0) delete n[id];
    return n;
  });
  const addFromChat = (id: string, delta: number) => {
    add(id, delta);
    if (delta > 0) window.__lovableEvents?.track?.("project.product_added_to_cart", { product_id: id, category: byId[id]?.c ?? "", source: "assistant" });
  };

  async function askAI(content: string) {
    const message = content.trim().slice(0, 1000);
    if (!message || busy) return;
    const history = [...log.filter((e) => !e.local).map((e) => ({ role: e.role, content: e.text })), { role: "user" as const, content: message }]
      .slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
    while (history[0]?.role !== "user") history.shift();
    push({ role: "user", text: message });
    setText(""); setBusy(true);
    window.__lovableEvents?.track?.("project.assistant_message_sent", { turn: history.filter((m) => m.role === "user").length });
    try {
      const res = await ask({ data: { messages: history } });
      push({ role: "assistant", text: res.reply, products: res.products });
    } catch {
      push({ role: "assistant", text: "حصلت مشكلة في الاتصال. جرب تاني بعد شوية.", local: true });
    } finally { setBusy(false); }
  }

  // ---- quote request inside the chat (same validation and server function as the cart sheet) ----
  function startQuote() {
    userLocal("📋 السلة وطلب عرض سعر");
    if (!ids.length) { say("السلة فاضية. اسألني عن منتج وأضيفه للسلة الأول، وبعدها نسجّل الطلب."); return; }
    say(`في سلتك:\n${ids.map((id) => `• ${byId[id]?.n ?? id} × ${nf(cart[id] ?? 0)}`).join("\n")}\n\nاسمك إيه؟`);
    requestKey.current = "";
    setFlow({ step: "name", name: "", phone: "", notes: "" });
  }
  function cancelFlow() { userLocal("❌ إلغاء"); setFlow(null); say("تمام، اتلغى. المنتجات لسه في السلة."); }
  function advance(raw: string) {
    if (!flow) return;
    const v = raw.trim();
    userLocal(v);
    setText("");
    if (flow.step === "name") {
      const r = customerSchema.shape.name.safeParse(v);
      if (!r.success) { say(r.error.issues[0]?.message ?? "اكتب الاسم تاني"); return; }
      setFlow({ ...flow, step: "phone", name: r.data }); say("رقم موبايلك / واتساب؟");
    } else if (flow.step === "phone") {
      const r = customerSchema.shape.phone.safeParse(normalizePhone(v));
      if (!r.success) { say(r.error.issues[0]?.message ?? "اكتب الرقم تاني"); return; }
      setFlow({ ...flow, step: "notes", phone: r.data }); say("عندك ملاحظات أو تفاصيل عن المشروع؟ (اكتبها أو اضغط «بدون ملاحظات»)");
    } else if (flow.step === "notes") {
      const notes = v === "-" ? "" : v.slice(0, 1000);
      setFlow({ ...flow, step: "confirm", notes });
      say(`راجع طلبك:\n${ids.map((id) => `• ${byId[id]?.n ?? id} × ${nf(cart[id] ?? 0)}`).join("\n")}\n👤 ${flow.name}\n📞 ${flow.phone}${notes ? `\n📝 ${notes}` : ""}`);
    }
  }
  async function submit() {
    if (!flow || flow.step !== "confirm" || busy) return;
    userLocal("✅ تأكيد وإرسال الطلب");
    if (!requestKey.current) requestKey.current = crypto.randomUUID();
    const parsed = quoteSchema.safeParse({
      requestKey: requestKey.current,
      customer: { name: flow.name, phone: flow.phone, email: "", company: "", address: "", notes: flow.notes },
      items: ids.map((id) => ({ id, quantity: cart[id] ?? 0 })),
    });
    if (!parsed.success) { say("راجع المنتجات والكميات في السلة وجرب تاني."); return; }
    setBusy(true);
    try {
      const saved = await save({ data: parsed.data });
      window.__lovableEvents?.track?.("project.quote_request_submitted", { item_count: parsed.data.items.length, unit_count: parsed.data.items.reduce((s, i) => s + i.quantity, 0) });
      say(`تم استلام طلب عرض السعر ✅\nفريق الشركة هيراجع المنتجات ويتواصل معاك على ${flow.phone} بالسعر النهائي والتوافر. مش محتاج تبعته تاني.\nرقم الطلب: ${saved.id}`);
      setCart({}); setFlow(null); requestKey.current = "";
    } catch {
      say("تعذر حفظ الطلب دلوقتي. جرّب تأكيد الطلب تاني؛ المنتجات لسه في السلة.");
    } finally { setBusy(false); }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const v = text.trim();
    if (!v || busy) return;
    if (flow && flow.step !== "confirm") advance(v);
    else if (flow) { setText(""); userLocal(v); say("اضغط «تأكيد وإرسال الطلب» أو «إلغاء»."); }
    else void askAI(v);
  };

  const chips: Chip[] = flow
    ? flow.step === "notes" ? [{ label: "بدون ملاحظات", run: () => advance("-") }, { label: "❌ إلغاء", run: cancelFlow }]
    : flow.step === "confirm" ? [{ label: "✅ تأكيد وإرسال الطلب", run: () => void submit() }, { label: "❌ إلغاء", run: cancelFlow }]
    : [{ label: "❌ إلغاء", run: cancelFlow }]
    : [
      { label: "📹 عايز كاميرات مراقبة", run: () => void askAI("عايز كاميرات مراقبة") },
      { label: "🧰 محتاج سيستم كامل", run: () => void askAI("محتاج سيستم مراقبة كامل، ساعدني أختار") },
      { label: count ? `📋 السلة وطلب عرض سعر (${nf(count)})` : "📋 السلة وطلب عرض سعر", run: startQuote },
      { label: "💰 الأسعار؟", run: () => { userLocal("💰 الأسعار؟"); say("الأسعار مش بتتعرض على الموقع. ضيف المنتجات للسلة واطلب عرض سعر، والشركة هتتواصل معاك بالسعر النهائي والتوافر."); } },
      { label: "📞 تواصل مع الشركة", run: () => { userLocal("📞 تواصل مع الشركة"); say(`تليفون / واتساب: ${CONTACT.phone}\nhttps://wa.me/${CONTACT.wa}\nالإيميل: ${CONTACT.email}`); } },
    ];
  const fresh = !log.some((e) => e.role === "user");

  return <div dir="rtl" className="flex h-dvh flex-col bg-background text-foreground">
    <header className="flex items-center gap-3 border-b border-border bg-ink px-4 py-3 text-ink-foreground" style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}>
      <Link to="/" aria-label="الرجوع للموقع" className="rounded p-1 hover:bg-ink-foreground/10"><ArrowRight className="h-5 w-5" /></Link>
      <Bot className="h-6 w-6 text-accent" />
      <div className="min-w-0 flex-1"><b className="block text-sm">مساعد لايت كرنت هاوس</b><small className="opacity-70">يرشحلك المنتجات ويسجّل طلب عرض السعر</small></div>
    </header>
    <div className="flex-1 space-y-3 overflow-y-auto p-4 text-[15px]" aria-live="polite">
      {log.map((e) => <div key={e.id} className="space-y-2">
        <Bubble role={e.role}>{e.text}</Bubble>
        {e.products?.map((p) => <ProductRow key={p.id} p={p} qty={cart[p.id] ?? 0} onAdd={(d) => addFromChat(p.id, d)} />)}
      </div>)}
      {busy && <Bubble role="assistant"><Loader2 className="inline h-4 w-4 animate-spin" /> بيكتب…</Bubble>}
      <div ref={endRef} />
    </div>
    <div className={fresh ? "flex flex-col gap-2 px-4 pb-2" : "flex gap-2 overflow-x-auto px-4 pb-2"}>
      {chips.map((c) => <button key={c.label} type="button" disabled={busy} onClick={c.run} className={`rounded-full border border-border bg-card px-4 py-2.5 text-sm hover:bg-muted disabled:opacity-50 ${fresh ? "text-start" : "shrink-0"}`}>{c.label}</button>)}
    </div>
    <form onSubmit={onSubmit} className="flex gap-2 border-t border-border p-3" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
      <input value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} disabled={busy} aria-label="رسالتك"
        inputMode={flow?.step === "phone" ? "tel" : "text"} enterKeyHint="send"
        placeholder={flow?.step === "name" ? "اكتب اسمك…" : flow?.step === "phone" ? "رقم الموبايل…" : flow?.step === "notes" ? "ملاحظاتك…" : "اسأل لايت كرنت هاوس…"}
        className="h-12 min-w-0 flex-1 rounded-full border border-input bg-card px-4 text-base focus:outline-none focus:ring-2 focus:ring-ring" />
      <Button type="submit" size="icon" disabled={busy || !text.trim()} aria-label="إرسال" className="h-12 w-12 rounded-full"><Send /></Button>
    </form>
  </div>;
}

function Linkify({ children }: { children: string }) {
  return <>{children.split(/(https?:\/\/\S+)/g).map((part, i) => /^https?:\/\//.test(part)
    ? <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="underline" dir="ltr">{part}</a> : part)}</>;
}

function Bubble({ role, children }: { role: "user" | "assistant"; children: ReactNode }) {
  return <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 leading-7 ${role === "user" ? "ms-auto bg-primary text-primary-foreground" : "bg-muted"}`}>
    {typeof children === "string" ? <Linkify>{children}</Linkify> : children}
  </div>;
}

function ProductRow({ p, qty, onAdd }: { p: Product; qty: number; onAdd: (delta: number) => void }) {
  return <div className="flex max-w-[85%] items-center gap-3 rounded-xl border border-border bg-card p-2">
    <img src={productImage(p)} alt="" width={56} height={56} className="h-14 w-14 shrink-0 rounded object-contain" />
    <div className="min-w-0 flex-1"><p className="line-clamp-2 text-xs font-semibold">{p.n}</p><small className={p.a === "in" ? "text-primary" : "text-destructive"}>● {AVAILABILITY_LABELS[p.a]}</small></div>
    {qty > 0
      ? <div className="flex items-center gap-1"><Button size="icon" variant="outline" onClick={() => onAdd(-1)} aria-label="إنقاص"><Minus /></Button><span className="min-w-5 text-center text-sm">{nf(qty)}</span><Button size="icon" variant="outline" onClick={() => onAdd(1)} disabled={qty >= 999} aria-label="زيادة"><Plus /></Button></div>
      : <Button size="sm" onClick={() => onAdd(1)} aria-label={`أضف ${p.n} للسلة`}><Plus />للسلة</Button>}
  </div>;
}

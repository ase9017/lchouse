# LCH Order Bot

تشغيل: `ADMIN_KEY=كلمة_سر_طويلة node server.js`  (Node 18+، من غير تثبيت أي حاجة)

- الشات: `http://localhost:3000/?t=lch`  (غيّر `t` لعميل تاني من tenants.json)
- الطلبات: `http://localhost:3000/admin?key=كلمة_السر`

## إشعارات الطلب (كلها اختيارية، فعّل اللي تحتاجه)
- إيميل (Resend): `RESEND_API_KEY`, `ORDER_EMAIL_TO=you@x.com`, `EMAIL_FROM="Orders <orders@yourdomain.com>"`
- تليجرام: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
- Webhook (Zapier/Make/n8n → واتساب أو Sheets): `WEBHOOK_URL`

## قبل ما تنشره
1. عدّل tenants.json: المنتجات الحقيقية، رقم واتساب (بصيغة 20xxxxxxxxxx)، المواعيد، التوصيل.
2. انشره على استضافة فيها Node (Railway / Render / VPS) ورا HTTPS.
3. بيانات الطلبات في data/orders.json (ملف واحد). لو الحجم كبر انقل لقاعدة بيانات.

## نشر على Render
ارفع المجلد على GitHub → Render: New → Blueprint (يقرأ render.yaml) → أدخل ADMIN_KEY و RESEND_API_KEY و ORDER_EMAIL_TO.
متغير DATA_DIR بيخلي الطلبات تتخزن على Disk دائم (/var/data).

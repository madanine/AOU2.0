# 🚀 إعدادات الإنتاج لـ AOU 2.0

> دليل سريع للإعدادات الإلزامية على Supabase وVercel/Netlify قبل النشر.

---

## ✅ 1. خطة Supabase

### Free Tier (لا يكفي):
- ❌ 60 concurrent connections — يفشل مع 200+ طالب
- ❌ 1GB Storage — يفشل بعد ~20 ملف assignment
- ❌ 500MB DB — يكفي لكن بدون احتياطي

### **Supabase Pro Tier ($25/شهر) — مطلوب:**
- ✅ 200 concurrent connections
- ✅ 100GB Storage (يكفي لـ 25 فصل من الواجبات)
- ✅ 8GB DB
- ✅ 250GB egress
- ✅ **PgBouncer Connection Pooler مفعّل تلقائياً**

**خطوة:** Supabase Dashboard → Settings → Billing → اشترك Pro.

---

## ✅ 2. استخدم Connection Pooler URL (الأهم للأداء)

### المشكلة:
المتصفح ينشئ connection جديد لكل طلب. مع 200 طالب يفتحون التطبيق دفعة واحدة، قد نضرب حد الـ 200 connection سريعاً.

### الحل: Transaction Pooler (port 6543)
يدير 200 طالب على ~10 connections فعلية.

### كيف تستخدمه:

**في Supabase Dashboard:**
1. Project Settings → Database → Connection string
2. اختر **Transaction** mode
3. انسخ الـ URL (يحتوي `:6543`)

**في `.env.local` للإنتاج:**
```bash
# Direct (للـ admin tools فقط)
VITE_SUPABASE_URL=https://xxx.supabase.co

# للـ writes الكثيفة (مستقبلاً)
# VITE_SUPABASE_POOLER_URL=postgres://postgres.xxx:[PASSWORD]@aws-0-us-east-1.pooler.supabase.com:6543/postgres
```

**ملاحظة:** Supabase JS SDK يستخدم الـ Direct URL لكنه يطبق pooling تلقائياً عبر PgBouncer داخل Supabase. لذلك مع Pro Tier، الـ pooling يحدث **شفافاً**.

---

## ✅ 3. Storage Settings

### Bucket policies (مفعّلة من migrations):
```
assignments (private bucket):
  - upload: المستخدم المصادق
  - read: عبر signed URL (1 hour expiry)
  - max size: 5MB لكل ملف (تم تخفيضه من 10MB)

profile-images (public):
  - upload: المستخدم لنفسه
  - read: عام
```

### استراتيجية التنظيف:
- **شهرياً:** اعمل query لـ submissions القديمة (> 1 سنة) وأرشف ملفاتها
- **نهاية كل فصل:** انقل ملفات الفصل القديم إلى cold storage

---

## ✅ 4. Realtime Settings

### في Supabase Dashboard:
1. Database → Replication → جدول `attendance`
2. تأكد **Realtime معطّل** لـ `attendance` و `participation` (الأدمن يحدّث، لا يحتاج realtime لكل طالب)
3. **Realtime مفعّل لـ:** `assignments` و `exams` (الطلاب يرون التحديثات فوراً)

> **الكود الحالي** يستخدم realtime للأدمن فقط (`storage.initRealtime` يتحقق من role).

---

## ✅ 5. Database Indexes

**تم إضافتها في `aou2_06_indexes.sql`:**
- 30+ index على الجداول الكبيرة
- ANALYZE تلقائي بعد الـ migration

**للتحقق:**
```sql
SELECT schemaname, tablename, indexname
FROM pg_indexes
WHERE schemaname = 'public'
ORDER BY tablename;
```

يجب أن ترى 30+ index.

---

## ✅ 6. نشر الفرونت اند

### Vercel (موصى به):
```bash
npm install -g vercel
vercel login
vercel --prod
```

**المزايا:**
- ✅ CDN عالمي مجاني → سرعة عالية على الموبايل
- ✅ HTTPS تلقائي
- ✅ Compression تلقائي
- ✅ Edge caching للـ static assets

### Environment Variables في Vercel:
```
VITE_SUPABASE_URL=https://xxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...
```

⚠️ **لا تضع SERVICE_ROLE_KEY في الفرونت أبداً.** يبقى في Supabase Edge Functions فقط.

---

## ✅ 7. Edge Functions Deployment

```bash
# تأكد من تثبيت supabase CLI
npm install -g supabase

# سجّل دخول
supabase login

# انشر
supabase functions deploy admin-create-user --project-ref <your-ref>
supabase functions deploy update-user-password --project-ref <your-ref>
```

---

## ✅ 8. مراقبة الأداء بعد النشر

### مؤشرات يجب مراقبتها يومياً:
1. **Supabase Dashboard → Database → Performance**
   - Active connections (يجب < 150)
   - Slow queries (> 1s)

2. **Supabase Dashboard → Storage → Usage**
   - حجم Storage الكلي
   - أكثر buckets استهلاكاً

3. **Supabase Dashboard → Edge Functions → Logs**
   - معدل الفشل
   - زمن الاستجابة المتوسط

### Alerts قابلة للإعداد:
- DB > 80% full
- Connections > 90% used
- Edge Functions error rate > 5%

---

## ✅ 9. خطة الـ Scaling عند الحاجة

| عدد المستخدمين | Plan | تكلفة شهرية |
|----------------|------|------------|
| < 100 نشط | Free | $0 |
| 100-500 نشط | **Pro** | **$25** |
| 500-2000 نشط | Team | $599 |
| 2000+ نشط | Enterprise | حسب الاتفاق |

**للوصول للـ 1000 طالب نشط:** Pro Tier كافٍ مع التحسينات الحالية.

---

## ✅ 10. Backup Strategy

### Daily Backups (مفعّلة في Pro tier تلقائياً):
- 7 backups محفوظة (آخر أسبوع)
- استعادة بضغطة زر

### Manual Backups (قبل أي migration كبيرة):
1. Database → Backups → Create backup
2. اكتب اسم وصفي: `before_aou2_migration_09`
3. تأكد من نجاح الـ backup قبل المتابعة

### Export Schema (نسخة احتياطية للكود):
```bash
supabase db dump --project-ref <your-ref> > backup_schema_$(date +%Y%m%d).sql
```

---

## 📋 Checklist قبل الإطلاق

- [ ] Supabase Pro tier مفعّل
- [ ] Daily Backups مفعّلة
- [ ] Backup يدوي قبل migrations
- [ ] جميع 9 migrations مُطبّقة بالترتيب (01 → 09)
- [ ] 2 Edge Functions deployed
- [ ] `npm run build` نجح بدون أخطاء
- [ ] Vercel/Netlify env vars مُعدّة
- [ ] HTTPS مفعّل
- [ ] اختبار تسجيل دخول لـ aouadmin + admin + supervisor + طالب
- [ ] اختبار إضافة طالب جديد (Edge Function admin-create-user)
- [ ] اختبار رصد حضور لـ 30+ طالب → تحقق من حفظ كامل
- [ ] اختبار تسليم assignment + autograde
- [ ] اختبار تصدير Excel (Exam + Enrollments)
- [ ] مراقبة Supabase Logs لمدة 24 ساعة بعد الإطلاق

**عند اكتمال كل النقاط:** الموقع جاهز للإطلاق بثقة كاملة. 🚀

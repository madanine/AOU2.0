/**
 * Edge Function: update-user-password
 * 
 * تُستدعى من الأدمن لتغيير باسوورد أي مستخدم في Supabase Auth.
 * تستخدم service_role key بأمان على الخادم — لا تُكشف أبداً للواجهة.
 * 
 * الطريق: POST /functions/v1/update-user-password
 * Body: { targetUserId: string, newPassword: string }
 * Headers: Authorization: Bearer <admin_access_token>
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// ✅ قيّد CORS بضبط ALLOWED_ORIGINS (قائمة مفصولة بفواصل) في إعدادات الدالة.
//    افتراضياً '*' (لا تغيير سلوكي) حتى تضبط نطاقك.
const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') || '*')
  .split(',').map((s) => s.trim()).filter(Boolean);

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') || '';
  const allowOrigin = ALLOWED_ORIGINS.includes('*')
    ? '*'
    : (ALLOWED_ORIGINS.includes(origin) ? origin : (ALLOWED_ORIGINS[0] || ''));
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  };
}

Deno.serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  // CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // 1. أنشئ client بصلاحيات كاملة (service_role)
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    // 2. تحقق من أن المستدعي مسجَّل دخول (من JWT في الـ header)
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);

    if (authError || !caller) {
      return new Response(JSON.stringify({ error: 'Invalid token' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 3. تحقق من صلاحية المستدعي:
    //    - aouadmin (المالك الأعلى) → يقدر دائماً
    //    - admin مع full_access → يقدر دائماً
    //    - admin مع permissions.passwords = true → يقدر (الصلاحية المخصصة)
    //    - أي مستخدم آخر → ممنوع
    const { data: callerProfile } = await supabaseAdmin
      .from('profiles')
      .select('role, university_id, full_access, admin_permissions')
      .eq('id', caller.id)
      .single();

    if (!callerProfile) {
      return new Response(JSON.stringify({ error: 'Caller profile not found' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const isMasterAdmin = callerProfile.university_id === 'aouadmin';
    const isAdmin = callerProfile.role === 'admin';
    const hasFullAccess = callerProfile.full_access === true;
    const hasPasswordPerm = (callerProfile.admin_permissions || {}).passwords === true;

    const canResetPasswords = isMasterAdmin
      || (isAdmin && hasFullAccess)
      || (isAdmin && hasPasswordPerm);

    if (!canResetPasswords) {
      return new Response(JSON.stringify({ error: 'Forbidden: insufficient permissions to reset passwords' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 4. استلم البيانات
    const { targetUserId, newPassword } = await req.json();

    if (!targetUserId || !newPassword) {
      return new Response(JSON.stringify({ error: 'targetUserId and newPassword are required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (newPassword.length < 6) {
      return new Response(JSON.stringify({ error: 'Password must be at least 6 characters' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 4.5. تحقق من نوع الـ target (حماية إضافية):
    //   - aouadmin → يقدر يغير أي شخص (بما فيه admins آخرين)
    //   - admin مع full_access → يقدر يغير أي شخص ما عدا aouadmin
    //   - admin مع passwords فقط → يقدر يغير الطلاب فقط (ليس admins/supervisors)
    const { data: targetProfile } = await supabaseAdmin
      .from('profiles')
      .select('role, university_id')
      .eq('id', targetUserId)
      .single();

    if (!targetProfile) {
      return new Response(JSON.stringify({ error: 'Target user not found' }), {
        status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // لا أحد يقدر يغير password aouadmin إلا aouadmin نفسه
    if (targetProfile.university_id === 'aouadmin' && !isMasterAdmin) {
      return new Response(JSON.stringify({ error: 'Forbidden: cannot change aouadmin password' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // admin مع passwords فقط (بدون full_access) → فقط للطلاب
    if (!isMasterAdmin && !hasFullAccess && hasPasswordPerm) {
      if (targetProfile.role !== 'student') {
        return new Response(JSON.stringify({ error: 'Forbidden: this permission only allows changing student passwords' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // 5. غيّر الباسوورد في Supabase Auth
    const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(
      targetUserId,
      { password: newPassword }
    );

    if (updateError) {
      if (updateError.message.toLowerCase().includes('not found')) {
        return new Response(JSON.stringify({
          error: 'Auth user not found; password was not changed',
        }), { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      throw updateError;
    }

    // 6. ✅ AOU 2.0: حدّث profile_passwords (الجدول الجديد المنفصل)
    //    aouadmin يحتاج رؤية الـ password — يأتي من هنا، ليس من profiles.password
    const { error: pwMirrorErr } = await supabaseAdmin
      .from('profile_passwords')
      .upsert({ user_id: targetUserId, password: newPassword }, { onConflict: 'user_id' });

    return new Response(JSON.stringify({
      success: true,
      warning: pwMirrorErr ? 'Auth updated; registry mirror failed' : undefined,
    }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});

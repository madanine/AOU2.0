/**
 * Edge Function: admin-create-user
 *
 * تُستدعى من الأدمن لإنشاء مستخدم جديد كامل (Auth + profile + password).
 * تستخدم service_role key بأمان على الخادم.
 *
 * Workflow:
 *   1. تحقق من أن المستدعي admin بصلاحية إنشاء users
 *   2. أنشئ auth.users entry عبر admin API
 *   3. أنشئ profile (id = auth.users.id)
 *   4. أنشئ profile_passwords entry
 *
 * Route: POST /functions/v1/admin-create-user
 * Body: {
 *   email: string,
 *   password: string,
 *   userData: { full_name, university_id, role, phone?, major?, ... }
 * }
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
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    // 1. تحقق من أن المستدعي مسجَّل دخول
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

    // 2. تحقق من صلاحية المستدعي (admin أو aouadmin مع صلاحية حسب الدور المُنشأ)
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

    const isAouAdmin = callerProfile.university_id === 'aouadmin';
    const isAdmin = callerProfile.role === 'admin';
    const hasFullAccess = callerProfile.full_access === true;
    const perms = callerProfile.admin_permissions || {};

    // 3. استلم البيانات
    const { email, password, userData } = await req.json();

    if (!email || !password || !userData) {
      return new Response(JSON.stringify({ error: 'email, password, userData required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (password.length < 6) {
      return new Response(JSON.stringify({ error: 'Password must be at least 6 characters' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const newRole = userData.role || 'student';

    // 4. تحقق من صلاحية إنشاء الدور المطلوب
    const canCreate = isAouAdmin
      || (isAdmin && hasFullAccess)
      || (isAdmin && newRole === 'student' && perms.students === true)
      || (isAdmin && newRole === 'supervisor' && perms.supervisors === true)
      || (isAdmin && newRole === 'admin' && (perms.createAdmin === true || perms.manageAdmins === true));

    if (!canCreate) {
      return new Response(JSON.stringify({ error: 'Forbidden: insufficient permissions to create this role' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // ✅ منع التصعيد: غير aouadmin لا يمنح صلاحيات حساسة ولا full_access.
    //    لا نعتمد على البودي — نُحيّد القيم الحساسة على الخادم.
    if (!isAouAdmin) {
      const SENSITIVE = ['createAdmin', 'deleteAdmin', 'passwords', 'manageAdmins'];
      if (userData.admin_permissions && typeof userData.admin_permissions === 'object') {
        for (const k of SENSITIVE) delete userData.admin_permissions[k];
      }
      if (userData.full_access === true) {
        console.warn(`Stripped full_access escalation attempt by caller ${caller.id}`);
      }
      userData.full_access = false;
      userData.can_access_registry = false;
      userData.canAccessRegistry = false;
    }

    // 5. تحقق أن الـ email و university_id غير مكررين
    const { data: existingByEmail } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('email', email)
      .maybeSingle();

    if (existingByEmail) {
      return new Response(JSON.stringify({ error: 'Email already exists' }), {
        status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (userData.university_id) {
      const { data: existingByUid } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('university_id', userData.university_id)
        .maybeSingle();

      if (existingByUid) {
        return new Response(JSON.stringify({ error: 'University ID already exists' }), {
          status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // 6. أنشئ Auth user (mark as email_confirmed لتجاوز email verification)
    const { data: authData, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        university_id: userData.university_id,
        role: newRole,
        full_name: userData.full_name
      }
    });

    if (createAuthErr || !authData?.user) {
      return new Response(JSON.stringify({ error: createAuthErr?.message || 'Failed to create auth user' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const newUserId = authData.user.id;

    // 7. أنشئ profile (الـ trigger handle_new_user قد ينشئ profile أساسي — نستخدم upsert لتحديثه)
    const profilePayload: any = {
      id: newUserId,
      email,
      full_name: userData.full_name,
      university_id: userData.university_id,
      role: newRole,
      phone: userData.phone || '',
      major: userData.major || '',
      nationality: userData.nationality || null,
      date_of_birth: userData.date_of_birth || null,
      passport_number: userData.passport_number || null,
      gender: userData.gender || null,
      assigned_courses: userData.assigned_courses || [],
      supervisor_permissions: userData.supervisor_permissions || null,
      admin_permissions: userData.admin_permissions || null,
      // ✅ full_access له معنى فقط لدور admin. لا نمنحه افتراضياً لطالب/مشرف.
      //    (حتى لو غير مؤثر في RLS، نتجنّب صفوفاً ذات full_access=true بلا داعٍ)
      full_access: newRole === 'admin' ? (userData.full_access === true) : false,
      can_access_registry: newRole === 'admin' ? (userData.can_access_registry === true) : false,
      is_disabled: false,
      created_at: new Date().toISOString()
    };

    const { error: profileErr } = await supabaseAdmin
      .from('profiles')
      .upsert(profilePayload, { onConflict: 'id' });

    if (profileErr) {
      // rollback: احذف auth user
      await supabaseAdmin.auth.admin.deleteUser(newUserId);
      return new Response(JSON.stringify({ error: 'Failed to create profile: ' + profileErr.message }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 8. أنشئ profile_passwords entry
    const { error: pwErr } = await supabaseAdmin
      .from('profile_passwords')
      .upsert({ user_id: newUserId, password }, { onConflict: 'user_id' });

    if (pwErr) {
      console.error('Failed to save profile_passwords:', pwErr);
      // لا rollback: Auth هو المصدر الرسمي والمستخدم يقدر يدخل.
      // نُرجع warning ليظهر للأدمن أن aouadmin قد لا يرى password.
    }

    return new Response(JSON.stringify({
      success: true,
      warning: pwErr ? 'Password not stored in registry; user can still login.' : undefined,
      user: {
        id: newUserId,
        email,
        ...profilePayload
      }
    }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message || 'Internal server error' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});

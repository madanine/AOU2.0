/**
 * Edge Function: admin-delete-user
 *
 * تحذف مستخدم نهائياً من Auth + profiles + profile_passwords.
 * بدونها: deleteUser تحذف من profiles فقط، auth.users يبقى → إعادة إنشاء بنفس الإيميل تفشل.
 *
 * Route: POST /functions/v1/admin-delete-user
 * Body: { targetUserId: string }
 * Headers: Authorization: Bearer <admin_access_token>
 *
 * Permissions:
 *   - aouadmin → أي شخص (ما عدا نفسه و aouadmin آخر)
 *   - admin بـ full_access → الطلاب/المشرفين/الأدمن الفرعيين
 *   - admin بـ students permission → الطلاب فقط
 *   - admin بـ supervisors permission → المشرفين فقط
 *   - admin بـ deleteAdmin (أو manageAdmins القديمة) → الأدمن الفرعيين فقط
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

    // 1. تحقق من المستدعي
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

    // 2. صلاحيات المستدعي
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
    const { targetUserId } = await req.json();

    if (!targetUserId) {
      return new Response(JSON.stringify({ error: 'targetUserId required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 4. منع الحذف الذاتي
    if (targetUserId === caller.id) {
      return new Response(JSON.stringify({ error: 'Cannot delete your own account' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 5. تحقق من نوع الـ target
    const { data: targetProfile } = await supabaseAdmin
      .from('profiles')
      .select('role, university_id, full_name')
      .eq('id', targetUserId)
      .single();

    if (!targetProfile) {
      if (!isAouAdmin && !(isAdmin && hasFullAccess)) {
        return new Response(JSON.stringify({ error: 'Forbidden: auth-only cleanup requires full admin access' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      // قد يكون auth.users بدون profile — احذف من auth فقط
      try {
        await supabaseAdmin.auth.admin.deleteUser(targetUserId);
        return new Response(JSON.stringify({ success: true, note: 'auth-only cleanup' }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch {
        return new Response(JSON.stringify({ error: 'Target not found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // 6. منع حذف aouadmin من أي شخص (حتى aouadmin آخر — احتياط)
    if (targetProfile.university_id === 'aouadmin') {
      return new Response(JSON.stringify({ error: 'Cannot delete aouadmin' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 7. تحقق من الصلاحية حسب دور الـ target
    const targetRole = targetProfile.role;
    let canDelete = false;

    if (isAouAdmin) {
      canDelete = true;
    } else if (isAdmin && hasFullAccess) {
      canDelete = true;
    } else if (isAdmin && targetRole === 'student' && perms.students === true) {
      canDelete = true;
    } else if (isAdmin && targetRole === 'supervisor' && perms.supervisors === true) {
      canDelete = true;
    } else if (isAdmin && targetRole === 'admin' && (perms.deleteAdmin === true || perms.manageAdmins === true)) {
      canDelete = true;
    }

    if (!canDelete) {
      return new Response(JSON.stringify({ error: 'Forbidden: insufficient permissions' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 8. احذف من auth.users أولاً — لو فشل لا نحذف profile ونترك الحساب في حالة غير متناسقة
    const { error: authErr } = await supabaseAdmin.auth.admin.deleteUser(targetUserId);

    if (authErr && !authErr.message.toLowerCase().includes('not found')) {
      return new Response(JSON.stringify({ error: 'Failed to delete auth user: ' + authErr.message }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 9. احذف profile (CASCADE يحذف profile_passwords + enrollments إن وُجدت)
    const { error: profileErr } = await supabaseAdmin
      .from('profiles')
      .delete()
      .eq('id', targetUserId);

    if (profileErr) {
      return new Response(JSON.stringify({ error: 'Failed to delete profile: ' + profileErr.message }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // ✅ تنظيف ملفات Storage الخاصة بالمستخدم (best-effort — لا يُفشل الحذف لو تعثّر)
    //    يمنع تراكم ملفات يتيمة (تكاليف + صورة رمزية) بعد حذف الحساب.
    const cleanupBucketFolder = async (bucket: string, folder: string) => {
      try {
        const { data: files } = await supabaseAdmin.storage.from(bucket).list(folder, { limit: 1000 });
        if (files && files.length > 0) {
          const paths = files.map((f: any) => `${folder}/${f.name}`);
          await supabaseAdmin.storage.from(bucket).remove(paths);
        }
      } catch (e) {
        console.warn(`Storage cleanup failed for ${bucket}/${folder}:`, e);
      }
    };
    await cleanupBucketFolder('assignments', targetUserId);
    await cleanupBucketFolder('profile-images', targetUserId);

    return new Response(JSON.stringify({ success: true }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message || 'Internal server error' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});

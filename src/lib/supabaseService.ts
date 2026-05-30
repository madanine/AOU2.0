
import { supabase } from '@/lib/supabase';
import { User, Course, Enrollment, SiteSettings, AttendanceRow, ParticipationRow, Semester, Assignment, Submission, AllowedStudent, Exam, ExamQuestion, ExamOption, ExamAttempt, ExamAnswer, ExamException, SemesterTranscript, TranscriptCourse, Ticket, TicketMessage, TicketKind, TicketStatus, WaitlistEntry, CourseSeatInfo, CalendarEvent, AppNotification, NotificationTemplate, NotificationAudience, PrepublishReport } from '@/types';

// ✅ Pagination helper — يتجاوز حد Supabase الافتراضي (1000 صف لكل request)
//    يجلب جميع الصفوف عبر pagination تلقائياً بحجم صفحة 1000.
//    استخدمها لكل جدول قد يتجاوز 1000 سجل في الإنتاج.
async function fetchAllPaginated<T = any>(
    tableBuilder: () => any,
    pageSize: number = 1000
): Promise<T[]> {
    const all: T[] = [];
    let from = 0;
    while (true) {
        const query = tableBuilder().range(from, from + pageSize - 1);
        const { data, error } = await query;
        if (error) throw error;
        if (!data || data.length === 0) break;
        all.push(...data);
        if (data.length < pageSize) break;
        from += pageSize;
    }
    return all;
}

// ✅ ضغط الصورة الرمزية قبل الرفع — يقلّل Storage/Egress على الجوال.
//    يصغّر لأقصى بُعد 512px ويحوّل JPEG. أي فشل → يرجّع الملف الأصلي (آمن).
async function compressImageForAvatar(file: File, maxDim = 512, quality = 0.82): Promise<File> {
    try {
        if (!file.type.startsWith('image/')) return file;
        // صغيرة أصلاً → لا تعيد الترميز
        if (file.size < 200 * 1024) return file;

        const dataUrl: string = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result as string);
            r.onerror = reject;
            r.readAsDataURL(file);
        });
        const img: HTMLImageElement = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = reject;
            i.src = dataUrl;
        });

        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return file;
        ctx.drawImage(img, 0, 0, w, h);

        const blob: Blob | null = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob || blob.size >= file.size) return file; // لو ما قلّ الحجم، أبقِ الأصل
        return new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
    } catch {
        return file;
    }
}

export const supabaseService = {
    // Auth
    async signIn(email: string, password: string) {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        return data.user;
    },

    async signUp(email: string, password: string, userData: any) {
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                data: userData
            }
        });
        if (error) throw error;

        // ✅ AOU 2.0: profiles بدون password (الجدول profile_passwords منفصل)
        // password يُحفظ عبر RPC update_user_password بعد signup
        if (data.user) {
            const { error: profileError } = await supabase.from('profiles').upsert({
                id: data.user.id,
                email: email,
                full_name: userData.full_name,
                university_id: userData.university_id,
                role: userData.role || 'student',
                phone: userData.phone || '',
                major: userData.major || '',
                nationality: userData.nationality || null,
                date_of_birth: userData.date_of_birth || null,
                passport_number: userData.passport_number || null,
                gender: userData.gender || null,
                created_at: new Date().toISOString()
            }, { onConflict: 'id' });

            if (profileError) {
                console.error('Profile creation/sync error:', profileError);
            }

            // ✅ احفظ password في profile_passwords عبر RPC (آمن، RLS-protected)
            try {
                await supabase.rpc('update_user_password', {
                    p_target_user_id: data.user.id,
                    p_new_password: password
                });
            } catch (e) {
                console.warn('Failed to save password to profile_passwords:', e);
            }
        }

        return data.user;
    },

    async signOut() {
        const { error } = await supabase.auth.signOut();
        if (error) throw error;
    },

    /**
     * ✅ AOU 2.0+: تحقق من الباسوورد الحالي بدون إعادة signInWithPassword
     *    قبل: ChangePassword/Profile كانوا يستدعون signInWithPassword للتحقق →
     *           يُطلق SIGNED_IN event ثاني → race condition محتمل + جلسة جديدة
     *    بعد: RPC verify_my_password يقارن مع profile_passwords مباشرة
     */
    async verifyMyPassword(password: string): Promise<boolean> {
        const { data, error } = await supabase.rpc('verify_my_password', {
            p_password: password
        });
        if (error) throw error;
        return data === true;
    },

    async getSession() {
        const { data: { session }, error } = await supabase.auth.getSession();
        if (error) throw error;
        return session;
    },

    async getProfile(_userId: string) {
        // ✅ AOU 2.0: RPC get_my_profile يرجع profile للـ caller فقط
        // ✅ أمان: لا نجلب password هنا — اللي يحتاجه (ChangePassword) يتحقق عبر verify_my_password RPC.
        //    تخزينه في الذاكرة + localStorage يكشفه عبر XSS أو جهاز مشترك.
        const { data, error } = await supabase.rpc('get_my_profile');
        if (error) throw error;
        // ✅ علامة مميزة: نجح الاستعلام لكن لا صف → الحساب محذوف فعلاً (ليس خطأ شبكة)
        if (!data) throw new Error('PROFILE_NOT_FOUND');

        return {
            ...data,
            fullName: data.full_name,
            universityId: data.university_id,
            nationality: data.nationality,
            dateOfBirth: data.date_of_birth,
            passportNumber: data.passport_number,
            gender: data.gender || undefined,
            assignedCourses: data.assigned_courses,
            supervisorPermissions: data.supervisor_permissions,
            permissions: data.admin_permissions,
            fullAccess: data.full_access,
            isDisabled: data.is_disabled,
            canAccessRegistry: data.can_access_registry,
            avatarUrl: data.avatar_url || null,
            sessionsRevokedAt: data.sessions_revoked_at ?? null,
            createdAt: data.created_at
        } as User;
    },

    async uploadAvatar(userId: string, file: File): Promise<string> {
        // ✅ ضغط قبل الرفع (يوفّر Storage/Egress). يرجّع الأصل عند أي فشل.
        const toUpload = await compressImageForAvatar(file);
        const ext = toUpload === file ? (file.name.split('.').pop() || 'jpg') : 'jpg';
        const path = `${userId}/avatar.${ext}`;

        // Upload (upsert so repeated uploads overwrite)
        const { error: uploadError } = await supabase.storage
            .from('profile-images')
            .upload(path, toUpload, { upsert: true, contentType: toUpload.type || 'image/jpeg' });

        if (uploadError) throw uploadError;

        // Get public URL
        const { data: urlData } = supabase.storage
            .from('profile-images')
            .getPublicUrl(path);

        const publicUrl = urlData.publicUrl;

        // Save URL to profiles table
        const { error: dbError } = await supabase
            .from('profiles')
            .update({ avatar_url: publicUrl })
            .eq('id', userId);

        if (dbError) throw dbError;

        return publicUrl;
    },

    async removeAvatar(userId: string): Promise<void> {
        const { error: dbError } = await supabase
            .from('profiles')
            .update({ avatar_url: null })
            .eq('id', userId);

        if (dbError) throw dbError;
    },

    // Assignment Storage (Private Bucket)
    async uploadAssignmentFile(studentId: string, file: File): Promise<string> {
        // ١. استخرج الامتداد بأمان
        const ext = (file.name.split('.').pop() || 'bin').toLowerCase();

        // ٢. نظّف اسم الملف — يدعم الأسماء العربية والمسافات وكل أحرف Unicode
        const baseName = file.name
            .replace(/\.[^/.]+$/, '')           // أزل الامتداد
            .replace(/[^a-zA-Z0-9\-_]/g, '_')   // استبدل كل شيء غير مدعوم بـ _
            .replace(/_+/g, '_')                 // لا تكرر _
            .slice(0, 40)                        // حدّ الطول
            || 'file';                           // fallback لو الاسم كله عربي

        const path = `${studentId}/${Date.now()}_${baseName}.${ext}`;

        // ٣. تحديد contentType بشكل صحيح — يحل مشكلة Android الذي يرسل type فارغاً
        const mimeMap: Record<string, string> = {
            pdf:  'application/pdf',
            docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            zip:  'application/zip',
        };
        const contentType = file.type || mimeMap[ext] || 'application/octet-stream';

        const { error: uploadError } = await supabase.storage
            .from('assignments')
            .upload(path, file, { contentType });

        if (uploadError) throw uploadError;

        return path;
    },

    async getSignedAssignmentFileUrl(path: string): Promise<string> {
        const { data, error } = await supabase.storage
            .from('assignments')
            .createSignedUrl(path, 60 * 60); // 1 hour expiry

        if (error || !data) {
            console.error('Error generating signed URL:', error);
            throw new Error('Failed to generate secure URL for file');
        }

        return data.signedUrl;
    },

    async getUsers(_requestingUniversityId?: string) {
        // ✅ AOU 2.0: RPC list_users_for_caller يقرر على السيرفر:
        //    - aouadmin يرى الجميع
        //    - admin/supervisor يرى الجميع بدون password
        //    - student يرى نفسه فقط
        //    Passwords دائماً تأتي من جدول profile_passwords المنفصل عبر RPC منفصل.
        const { data, error } = await supabase.rpc('list_users_for_caller');
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];

        // إذا aouadmin، نجلب map من passwords (RPC آمن يتحقق من aouadmin)
        let passwordsMap: Record<string, string> = {};
        try {
            const { data: pwMap } = await supabase.rpc('get_passwords_map');
            if (pwMap && typeof pwMap === 'object') {
                passwordsMap = pwMap as Record<string, string>;
            }
        } catch {
            // غير aouadmin — RPC يرفض. هذا متوقع.
        }

        return rows.map(p => ({
            ...p,
            fullName: p.full_name,
            universityId: p.university_id,
            password: passwordsMap[p.id] || undefined,  // aouadmin only
            nationality: p.nationality,
            dateOfBirth: p.date_of_birth,
            passportNumber: p.passport_number,
            gender: p.gender || undefined,
            avatarUrl: p.avatar_url || undefined,
            assignedCourses: p.assigned_courses,
            supervisorPermissions: p.supervisor_permissions,
            permissions: p.admin_permissions,
            fullAccess: p.full_access,
            isDisabled: p.is_disabled,
            canAccessRegistry: p.can_access_registry,
            sessionsRevokedAt: p.sessions_revoked_at ?? null,
            createdAt: p.created_at
        })) as User[];
    },

    async upsertUser(user: User) {
        // Safe check: and UUID must follow the standard pattern
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id) ||
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id);

        const payload: any = {
            email: user.email || `${user.universityId}@aou.edu`,
            full_name: user.fullName,
            role: user.role,
            university_id: user.universityId,
            phone: user.phone || '',
            major: user.major || '',
            nationality: user.nationality || null,
            date_of_birth: user.dateOfBirth || null,
            passport_number: user.passportNumber || null,
            gender: user.gender || null,
            password: user.password,
            assigned_courses: user.assignedCourses || [],
            supervisor_permissions: user.supervisorPermissions || null,
            admin_permissions: user.permissions || null,
            full_access: user.fullAccess === undefined ? true : user.fullAccess,
            can_access_registry: user.canAccessRegistry || false,
            is_disabled: user.isDisabled || false,
            avatar_url: user.avatarUrl || null
        };

        if (isUUID) payload.id = user.id;

        // ✅ AOU 2.0: لا نُرسل password ضمن payload — له RPC منفصل (profile_passwords)
        delete payload.password;

        const session = (await supabase.auth.getSession()).data.session;
        if (!session?.user?.id) {
            throw new Error('Not authenticated — please log in again');
        }

        const isSelfUpdate = session.user.id === user.id;

        if (isSelfUpdate) {
            // ✅ المستخدم يحدّث بياناته الشخصية — فقط الأعمدة المسموحة
            //    (REVOKE UPDATE on role/admin_permissions/full_access — منع الترقية الذاتية)
            const selfSafePayload: any = {
                email: payload.email,
                full_name: payload.full_name,
                phone: payload.phone,
                major: payload.major,
                nationality: payload.nationality,
                date_of_birth: payload.date_of_birth,
                passport_number: payload.passport_number,
                gender: payload.gender,
                avatar_url: payload.avatar_url
            };
            const { error } = await supabase.from('profiles').update(selfSafePayload).eq('id', user.id);
            if (error) throw error;
        } else {
            // ✅ الأدمن يحدّث مستخدم آخر — admin_upsert_profile RPC (SECURITY DEFINER)
            const { error: rpcError } = await supabase.rpc('admin_upsert_profile', {
                p_caller_id: session.user.id,
                p_payload: payload
            });

            if (rpcError) {
                // إذا الـ RPC فشل، ربما المستدعي ليس admin → throw
                throw new Error(`Failed to update user: ${rpcError.message}`);
            }
        }

        // ✅ password (إن تم تمريره) يُخزَّن في profile_passwords عبر RPC منفصل
        if (user.password && user.id) {
            try {
                await supabase.rpc('update_user_password', {
                    p_target_user_id: user.id,
                    p_new_password: user.password
                });
            } catch (e) {
                console.warn('Failed to update password in profile_passwords:', e);
            }
        }
    },

    // ============================================================================
    // ✅ AOU 2.0: إنشاء مستخدم جديد كامل (Auth + profile + password) من admin
    // ============================================================================
    // الـ Edge Function admin-create-user يستخدم service_role لإنشاء auth.users + profile.
    // بدون هذه الدالة، الطالب الجديد لن يقدر يدخل (لا auth.users entry).
    async adminCreateUser(params: {
        email: string;
        password: string;
        userData: {
            full_name: string;
            university_id: string;
            role: 'student' | 'admin' | 'supervisor';
            phone?: string;
            major?: string;
            nationality?: string;
            date_of_birth?: string;
            passport_number?: string;
            gender?: 'male' | 'female';
            assigned_courses?: string[];
            supervisor_permissions?: any;
            admin_permissions?: any;
            full_access?: boolean;
            can_access_registry?: boolean;
        };
    }): Promise<{ success: boolean; user: any }> {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error('Not authenticated');

        const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
        const response = await fetch(`${supabaseUrl}/functions/v1/admin-create-user`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`,
            },
            body: JSON.stringify(params),
        });

        const result = await response.json();
        if (!response.ok || result.success !== true) {
            throw new Error(result.error || result.warning || 'Failed to create user');
        }
        return result;
    },

    async deleteUser(userId: string) {
        // ✅ AOU 2.0: حذف عبر Edge Function admin-delete-user
        //    يحذف من Auth + profiles + profile_passwords معاً.
        //    بدون هذا، auth.users يبقى → إعادة إنشاء بنفس الإيميل تفشل.
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error('Not authenticated');

        const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
        const response = await fetch(`${supabaseUrl}/functions/v1/admin-delete-user`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ targetUserId: userId }),
        });

        const result = await response.json();
        if (!response.ok || result.success !== true) {
            throw new Error(result.error || result.warning || 'Failed to delete user');
        }
    },

    /**
     * يستدعي Edge Function لتغيير باسوورد مستخدم من قِبَل الأدمن.
     * يحدّث Supabase Auth + profiles.password معاً.
     * يعمل فقط من حساب aouadmin.
     */
    async adminResetUserPassword(targetUserId: string, newPassword: string): Promise<{ success: boolean; warning?: string }> {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error('Not authenticated');

        const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
        const response = await fetch(`${supabaseUrl}/functions/v1/update-user-password`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ targetUserId, newPassword }),
        });

        const result = await response.json();
        if (!response.ok || result.success !== true) {
            throw new Error(result.error || result.warning || 'Failed to reset password');
        }
        // ✅ بعد تغيير الرمز: ألغِ جلسات المستخدم على كل أجهزته (يُخرَج تلقائيًا)
        await supabaseService.revokeUserSessions(targetUserId).catch(() => {});
        return result;
    },

    /**
     * يلغي جلسات مستخدم (يضبط sessions_revoked_at = now()).
     * الواجهة تعيد التحقق دوريًا وتُخرج المستخدم إن كان login قبل هذا الوقت.
     * للأدمن فقط (مفروض في الـ RPC).
     */
    async revokeUserSessions(userId: string): Promise<void> {
        const { error } = await supabase.rpc('revoke_user_sessions', { p_user_id: userId });
        if (error) throw error;
    },

    // Courses
    async getCourses() {
        // ✅ pagination: عدد المواد قد يتجاوز 1000 مع تعدد الفصول
        const data = await fetchAllPaginated<any>(() => supabase.from('courses').select('*'));
        return (data || []).map(c => ({
            ...c,
            isRegistrationEnabled: c.is_registration_enabled,
            semesterId: c.semester_id,
            title_ar: c.title_ar || c.title,
            description_ar: c.description_ar || undefined,
            doctor_ar: c.doctor_ar || undefined,
            whatsappLink: c.whatsapp_link,
            telegramLink: c.telegram_link,
            lectureLink: c.lecture_link,
            notes: c.notes,
            // ✅ AOU 2.0: grading override
            lectureCount: c.lecture_count ?? undefined,
            gradingScheme: c.grading_scheme ?? undefined,
            // ✅ ربط بالتخصصات
            isShared: c.is_shared ?? false,
            availableMajors: c.available_majors ?? [],
            // ✅ سعة المقاعد
            capacity: c.capacity ?? null,
        })) as Course[];
    },

    async upsertCourse(course: Course) {
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(course.id);

        const payload: any = {
            title: course.title,
            title_ar: course.title_ar,
            description: course.description,
            doctor: course.doctor,
            day: course.day,
            time: course.time,
            is_registration_enabled: course.isRegistrationEnabled,
            whatsapp_link: course.whatsappLink,
            telegram_link: course.telegramLink,
            lecture_link: course.lectureLink,
            notes: course.notes,
            // ✅ AOU 2.0: grading override (null = inherit from semester)
            lecture_count: course.lectureCount ?? null,
            grading_scheme: course.gradingScheme ?? null,
            // ✅ ربط بالتخصصات
            is_shared: course.isShared ?? false,
            available_majors: course.availableMajors ?? [],
            // ✅ سعة المقاعد
            capacity: course.capacity ?? null,
            semester_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(course.semesterId || '')
                ? course.semesterId
                : null
        };

        // Always include ID since it is required for onConflict: 'id'
        payload.id = course.id;

        const { error } = await supabase
            .from('courses')
            .upsert(payload, { onConflict: 'id' });

        if (error) {
            console.error('Course Upsert Error:', error);
            throw error; // Throw so the UI can handle the error
        }
    },

    async deleteCourse(courseId: string) {
        const { error } = await supabase.from('courses').delete().eq('id', courseId);
        if (error) throw error;
    },

    // ✅ Bulk upsert للمواد — طلب واحد (chunked) بدل طلب لكل مادة
    async bulkUpsertCourses(courses: Course[]) {
        if (courses.length === 0) return;
        const CHUNK = 200;
        for (let i = 0; i < courses.length; i += CHUNK) {
            const chunk = courses.slice(i, i + CHUNK).map(course => ({
                id: course.id,
                title: course.title,
                title_ar: course.title_ar,
                description: course.description,
                doctor: course.doctor,
                day: course.day,
                time: course.time,
                is_registration_enabled: course.isRegistrationEnabled,
                whatsapp_link: course.whatsappLink,
                telegram_link: course.telegramLink,
                lecture_link: course.lectureLink,
                notes: course.notes,
                lecture_count: course.lectureCount ?? null,
                grading_scheme: course.gradingScheme ?? null,
                is_shared: course.isShared ?? false,
                available_majors: course.availableMajors ?? [],
                capacity: course.capacity ?? null,
                semester_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(course.semesterId || '')
                    ? course.semesterId
                    : null
            }));
            const { error } = await supabase.from('courses').upsert(chunk, { onConflict: 'id' });
            if (error) throw error;
        }
    },

    // Enrollments
    async getEnrollments(studentId?: string) {
        // ✅ pagination: 200 طالب × ~5 مواد × ~5 فصول قد يتجاوز 5000 سجل
        const data = await fetchAllPaginated<any>(() => {
            let q = supabase.from('enrollments').select('id, student_id, course_id, enrolled_at, semester_id');
            if (studentId) q = q.eq('student_id', studentId);
            return q;
        });
        return (data || [])
            // Guard: exclude legacy records with no semester_id — they are orphaned ghost data
            .filter(e => e.semester_id != null)
            .map(e => ({
                ...e,
                studentId: e.student_id,
                courseId: e.course_id,
                enrolledAt: e.enrolled_at,
                semesterId: e.semester_id
            })) as Enrollment[];
    },


    async upsertEnrollment(enrollment: Enrollment) {
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(enrollment.id);
        const payload: any = {
            student_id: enrollment.studentId,
            course_id: enrollment.courseId,
            enrolled_at: enrollment.enrolledAt,
            semester_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(enrollment.semesterId || '') ? enrollment.semesterId : null
        };
        if (isUUID) payload.id = enrollment.id;

        const { error } = await supabase.from('enrollments').upsert(payload);
        if (error) throw error;
    },

    async deleteEnrollment(id: string) {
        const { error } = await supabase.from('enrollments').delete().eq('id', id);
        if (error) throw error;
    },

    // ============================================================================
    // ✅ Tickets — الطلبات والاعتراضات (نمط موحّد)
    // ============================================================================
    _mapTicket(t: any): Ticket {
        return {
            id: t.id,
            studentId: t.student_id,
            kind: t.kind,
            subtype: t.subtype,
            targetId: t.target_id,
            courseId: t.course_id,
            title: t.title,
            body: t.body,
            meta: t.meta ?? null,
            status: t.status,
            adminResponse: t.admin_response ?? null,
            attachmentUrl: t.attachment_url ?? null,
            createdAt: t.created_at,
            updatedAt: t.updated_at,
            resolvedAt: t.resolved_at ?? null,
        } as Ticket;
    },

    async createTicket(input: {
        studentId: string;
        kind: TicketKind;
        subtype: string;
        title: string;
        body: string;
        courseId?: string | null;
        targetId?: string | null;
        meta?: Record<string, any> | null;
        attachmentUrl?: string | null;
    }): Promise<Ticket> {
        const payload = {
            student_id: input.studentId,
            kind: input.kind,
            subtype: input.subtype,
            title: input.title,
            body: input.body,
            course_id: input.courseId ?? null,
            target_id: input.targetId ?? null,
            meta: input.meta ?? null,
            attachment_url: input.attachmentUrl ?? null,
            status: 'new',
        };
        const { data, error } = await supabase.from('tickets').insert(payload).select().single();
        if (error) {
            // 23505 = انتهاك unique index (تكرار طلب/اعتراض)
            if ((error as any).code === '23505') {
                throw new Error(input.kind === 'appeal' ? 'DUPLICATE_APPEAL' : 'DUPLICATE_REQUEST');
            }
            throw error;
        }
        return supabaseService._mapTicket(data);
    },

    async getMyTickets(): Promise<Ticket[]> {
        const { data, error } = await supabase
            .from('tickets')
            .select('*')
            .order('created_at', { ascending: false });
        if (error) throw error;
        return (data || []).map(supabaseService._mapTicket);
    },

    async getTicketsForAdmin(kind?: TicketKind): Promise<Ticket[]> {
        let q = supabase.from('tickets').select('*').order('updated_at', { ascending: false });
        if (kind) q = q.eq('kind', kind);
        const { data, error } = await q;
        if (error) throw error;
        return (data || []).map(supabaseService._mapTicket);
    },

    async updateTicket(id: string, changes: { status?: TicketStatus; adminResponse?: string | null }): Promise<void> {
        const payload: any = {};
        if (changes.status !== undefined) payload.status = changes.status;
        if (changes.adminResponse !== undefined) payload.admin_response = changes.adminResponse;
        const { error } = await supabase.from('tickets').update(payload).eq('id', id);
        if (error) throw error;
    },

    async getTicketMessages(ticketId: string): Promise<TicketMessage[]> {
        const { data, error } = await supabase
            .from('ticket_messages')
            .select('*')
            .eq('ticket_id', ticketId)
            .order('created_at', { ascending: true });
        if (error) throw error;
        return (data || []).map((m: any) => ({
            id: m.id,
            ticketId: m.ticket_id,
            senderId: m.sender_id,
            senderRole: m.sender_role,
            body: m.body,
            createdAt: m.created_at,
        }));
    },

    async addTicketMessage(ticketId: string, senderId: string, senderRole: 'student' | 'admin', body: string): Promise<void> {
        const { error } = await supabase.from('ticket_messages').insert({
            ticket_id: ticketId,
            sender_id: senderId,
            sender_role: senderRole,
            body,
        });
        if (error) throw error;
    },

    // ============================================================================
    // ✅ سعة المقاعد + قائمة الانتظار
    // ============================================================================
    async getCourseSeatInfo(semesterId: string): Promise<CourseSeatInfo[]> {
        const { data, error } = await supabase.rpc('get_course_seat_info', { p_semester_id: semesterId });
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];
        return rows.map(r => ({
            courseId: r.course_id,
            capacity: r.capacity ?? null,
            enrolled: r.enrolled ?? 0,
            waiting: r.waiting ?? 0,
        }));
    },

    async getMyWaitlist(): Promise<WaitlistEntry[]> {
        const { data, error } = await supabase
            .from('waitlist_entries')
            .select('*')
            .order('created_at', { ascending: true });
        if (error) throw error;
        return (data || []).map(supabaseService._mapWaitlist);
    },

    async getWaitlistForAdmin(): Promise<WaitlistEntry[]> {
        const { data, error } = await supabase
            .from('waitlist_entries')
            .select('*')
            .eq('status', 'waiting')
            .order('created_at', { ascending: true });
        if (error) throw error;
        return (data || []).map(supabaseService._mapWaitlist);
    },

    _mapWaitlist(w: any): WaitlistEntry {
        return {
            id: w.id,
            studentId: w.student_id,
            courseId: w.course_id,
            semesterId: w.semester_id,
            status: w.status,
            createdAt: w.created_at,
        };
    },

    async joinWaitlist(studentId: string, courseId: string, semesterId: string): Promise<void> {
        const { error } = await supabase.from('waitlist_entries').insert({
            student_id: studentId, course_id: courseId, semester_id: semesterId, status: 'waiting',
        });
        if (error) {
            if ((error as any).code === '23505') throw new Error('ALREADY_WAITING');
            throw error;
        }
    },

    async leaveWaitlist(id: string): Promise<void> {
        const { error } = await supabase.from('waitlist_entries').delete().eq('id', id);
        if (error) throw error;
    },

    async getMyWaitlistPosition(courseId: string): Promise<number> {
        const { data, error } = await supabase.rpc('get_my_waitlist_position', { p_course_id: courseId });
        if (error) throw error;
        return (data as number) ?? 0;
    },

    async setWaitlistStatus(id: string, status: 'waiting' | 'accepted' | 'removed'): Promise<void> {
        const { error } = await supabase.from('waitlist_entries').update({ status }).eq('id', id);
        if (error) throw error;
    },

    // ============================================================================
    // ✅ التقويم الأكاديمي
    // ============================================================================
    _mapCalendar(e: any): CalendarEvent {
        return {
            id: e.id,
            title: e.title,
            type: e.type,
            eventDate: e.event_date,
            description: e.description ?? null,
            pdfUrl: e.pdf_url ?? null,
            audience: e.audience,
            courseId: e.course_id ?? null,
            createdAt: e.created_at,
        };
    },

    async getCalendarEvents(): Promise<CalendarEvent[]> {
        const { data, error } = await supabase
            .from('calendar_events')
            .select('*')
            .order('event_date', { ascending: true });
        if (error) throw error;
        return (data || []).map(supabaseService._mapCalendar);
    },

    async createCalendarEvent(input: {
        title: string; type: CalendarEvent['type']; eventDate: string;
        description?: string | null; pdfUrl?: string | null;
        audience: CalendarEvent['audience']; courseId?: string | null; createdBy?: string | null;
    }): Promise<CalendarEvent> {
        const { data, error } = await supabase.from('calendar_events').insert({
            title: input.title,
            type: input.type,
            event_date: input.eventDate,
            description: input.description ?? null,
            pdf_url: input.pdfUrl ?? null,
            audience: input.audience,
            course_id: input.courseId ?? null,
            created_by: input.createdBy ?? null,
        }).select().single();
        if (error) throw error;
        return supabaseService._mapCalendar(data);
    },

    async updateCalendarEvent(id: string, input: Partial<{
        title: string; type: CalendarEvent['type']; eventDate: string;
        description: string | null; pdfUrl: string | null;
        audience: CalendarEvent['audience']; courseId: string | null;
    }>): Promise<void> {
        const payload: any = {};
        if (input.title !== undefined) payload.title = input.title;
        if (input.type !== undefined) payload.type = input.type;
        if (input.eventDate !== undefined) payload.event_date = input.eventDate;
        if (input.description !== undefined) payload.description = input.description;
        if (input.pdfUrl !== undefined) payload.pdf_url = input.pdfUrl;
        if (input.audience !== undefined) payload.audience = input.audience;
        if (input.courseId !== undefined) payload.course_id = input.courseId;
        const { error } = await supabase.from('calendar_events').update(payload).eq('id', id);
        if (error) throw error;
    },

    async deleteCalendarEvent(id: string): Promise<void> {
        const { error } = await supabase.from('calendar_events').delete().eq('id', id);
        if (error) throw error;
    },

    async uploadCalendarPdf(file: File): Promise<string> {
        const ext = file.name.split('.').pop() || 'pdf';
        const path = `events/${crypto.randomUUID()}.${ext}`;
        const { error } = await supabase.storage.from('calendar').upload(path, file, {
            cacheControl: '31536000', upsert: false, contentType: file.type || 'application/pdf',
        });
        if (error) throw error;
        const { data } = supabase.storage.from('calendar').getPublicUrl(path);
        return data.publicUrl;
    },

    // ============================================================================
    // ✅ الإشعارات
    // ============================================================================
    _mapNotification(n: any): AppNotification {
        return {
            id: n.id, title: n.title, body: n.body,
            audienceType: n.audience_type, audienceId: n.audience_id ?? null,
            link: n.link ?? null, createdAt: n.created_at,
        };
    },

    async getMyNotifications(userId: string): Promise<AppNotification[]> {
        const [notifsRes, readsRes] = await Promise.all([
            supabase.from('notifications').select('*').order('created_at', { ascending: false }).limit(100),
            supabase.from('notification_reads').select('notification_id').eq('user_id', userId),
        ]);
        if (notifsRes.error) throw notifsRes.error;
        const readSet = new Set((readsRes.data || []).map((r: any) => r.notification_id));
        return (notifsRes.data || []).map((n: any) => ({ ...supabaseService._mapNotification(n), read: readSet.has(n.id) }));
    },

    async getUnreadNotificationCount(userId: string): Promise<number> {
        // ✅ RPC خفيف يرجّع رقم العدّ فقط (بدل جلب 100 إشعار + كل القراءات)
        try {
            const { data, error } = await supabase.rpc('get_my_unread_notification_count');
            if (error) throw error;
            if (typeof data === 'number') return data;
        } catch (e: any) {
            // Fallback لو RPC غير مطبَّقة بعد (قبل migration 32)
            const isMissing = e?.code === 'PGRST202' ||
                (typeof e?.message === 'string' && e.message.toLowerCase().includes('not exist'));
            if (!isMissing) console.warn('unread count RPC failed, falling back:', e?.message || e);
        }
        const list = await supabaseService.getMyNotifications(userId);
        return list.filter(n => !n.read).length;
    },

    async markNotificationRead(notificationId: string, userId: string): Promise<void> {
        const { error } = await supabase.from('notification_reads')
            .upsert({ notification_id: notificationId, user_id: userId }, { onConflict: 'notification_id,user_id' });
        if (error) throw error;
    },

    async markAllNotificationsRead(userId: string, ids: string[]): Promise<void> {
        if (ids.length === 0) return;
        const rows = ids.map(id => ({ notification_id: id, user_id: userId }));
        const { error } = await supabase.from('notification_reads').upsert(rows, { onConflict: 'notification_id,user_id' });
        if (error) throw error;
    },

    async createNotification(input: {
        title: string; body: string; audienceType: NotificationAudience;
        audienceId?: string | null; link?: string | null; createdBy?: string | null;
    }): Promise<void> {
        const { error } = await supabase.from('notifications').insert({
            title: input.title, body: input.body,
            audience_type: input.audienceType, audience_id: input.audienceId ?? null,
            link: input.link ?? null, created_by: input.createdBy ?? null,
        });
        if (error) throw error;
    },

    async getNotificationTemplates(): Promise<NotificationTemplate[]> {
        const { data, error } = await supabase.from('notification_templates').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        return (data || []).map((t: any) => ({ id: t.id, name: t.name, title: t.title, body: t.body, type: t.type ?? null, createdAt: t.created_at }));
    },

    async saveNotificationTemplate(input: { id?: string; name: string; title: string; body: string; type?: string | null }): Promise<void> {
        const payload: any = { name: input.name, title: input.title, body: input.body, type: input.type ?? null };
        if (input.id) payload.id = input.id;
        const { error } = await supabase.from('notification_templates').upsert(payload);
        if (error) throw error;
    },

    async deleteNotificationTemplate(id: string): Promise<void> {
        const { error } = await supabase.from('notification_templates').delete().eq('id', id);
        if (error) throw error;
    },

    // ============================================================================
    // ✅ أرشفة الفصل + فحص قبل النشر
    // ============================================================================
    async setSemesterArchived(semesterId: string, archived: boolean): Promise<void> {
        const { error } = await supabase.rpc('set_semester_archived', { p_semester_id: semesterId, p_archived: archived });
        if (error) throw error;
    },

    async prepublishCheck(semesterId: string): Promise<PrepublishReport> {
        const { data, error } = await supabase.rpc('prepublish_check', { p_semester_id: semesterId });
        if (error) throw error;
        return data as PrepublishReport;
    },

    // ✅ عدد الأسئلة لكل امتحان (لتنبيهات الأدمن) — استعلام واحد خفيف
    async getExamQuestionCounts(): Promise<Record<string, number>> {
        const { data, error } = await supabase.from('exam_questions').select('exam_id');
        if (error) throw error;
        const counts: Record<string, number> = {};
        (data || []).forEach((r: any) => { counts[r.exam_id] = (counts[r.exam_id] || 0) + 1; });
        return counts;
    },

    // Site Settings
    async getSettings() {
        const { data, error } = await supabase.from('site_settings').select('data').eq('id', 1).single();
        if (error && error.code !== 'PGRST116') throw error;
        return data?.data as SiteSettings;
    },

    async updateSettings(settings: SiteSettings) {
        const { error } = await supabase.from('site_settings').upsert({ id: 1, data: settings });
        if (error) throw error;
    },

    // Semesters
    async getSemesters() {
        const { data, error } = await supabase.from('semesters').select('*');
        if (error) throw error;
        return (data || []).map(s => ({
            id: s.id,
            name: s.name,
            createdAt: s.created_at,
            // ✅ AOU 2.0: إعدادات الفصل (defaults للفصول القديمة)
            lectureCount: s.lecture_count ?? 12,
            totalGrade: s.total_grade ?? 100,
            gradingScheme: s.grading_scheme ?? {
                attendance: 20,
                participation: 5,
                assignments: 25,
                final: 50,
            },
            maxCourses: s.max_courses ?? undefined,
            isArchived: s.is_archived ?? false,
        })) as Semester[];
    },

    async upsertSemester(semester: Semester) {
        const payload: any = {
            id: semester.id,
            name: semester.name,
            created_at: semester.createdAt,
            is_active: false, // default, managed by logic
            // ✅ AOU 2.0
            lecture_count: semester.lectureCount ?? 12,
            total_grade: semester.totalGrade ?? 100,
            grading_scheme: semester.gradingScheme ?? {
                attendance: 20,
                participation: 5,
                assignments: 25,
                final: 50,
            },
            max_courses: semester.maxCourses ?? null,
        };
        const { error } = await supabase.from('semesters').upsert(payload);
        if (error) throw error;
    },

    // ============================================================================
    // ✅ AOU 2.0: Grade Computation RPCs
    // ============================================================================
    async getEffectiveCourseGrading(courseId: string): Promise<{
        grading_scheme: any;
        lecture_count: number;
        is_overridden: boolean;
    }> {
        const { data, error } = await supabase.rpc('get_effective_course_grading', {
            p_course_id: courseId
        });
        if (error) throw error;
        return data as any;
    },

    async computeStudentFinalGrade(studentId: string, courseId: string) {
        const { data, error } = await supabase.rpc('compute_student_final_grade', {
            p_student_id: studentId,
            p_course_id: courseId,
        });
        if (error) throw error;
        return data;
    },

    async computeAllGradesForCourse(courseId: string) {
        const { data, error } = await supabase.rpc('compute_all_grades_for_course', {
            p_course_id: courseId,
        });
        if (error) throw error;
        return data as Record<string, any>;
    },

    // course_final_grades CRUD
    async upsertCourseFinalGrade(params: {
        courseId: string;
        studentId: string;
        semesterId?: string;
        finalGrade: number;
        notes?: string;
    }): Promise<void> {
        const { error } = await supabase.from('course_final_grades').upsert({
            course_id: params.courseId,
            student_id: params.studentId,
            semester_id: params.semesterId || null,
            final_grade: params.finalGrade,
            notes: params.notes || null,
            updated_at: new Date().toISOString(),
        }, { onConflict: 'course_id,student_id' });
        if (error) throw error;
    },

    async getCourseFinalGrades(courseId: string) {
        const { data, error } = await supabase
            .from('course_final_grades')
            .select('*')
            .eq('course_id', courseId);
        if (error) throw error;
        return (data || []).map((g: any) => ({
            id: g.id,
            courseId: g.course_id,
            studentId: g.student_id,
            semesterId: g.semester_id,
            finalGrade: Number(g.final_grade),
            notes: g.notes,
            createdAt: g.created_at,
            updatedAt: g.updated_at,
        }));
    },

    async deleteCourseFinalGrade(courseId: string, studentId: string): Promise<void> {
        const { error } = await supabase
            .from('course_final_grades')
            .delete()
            .eq('course_id', courseId)
            .eq('student_id', studentId);
        if (error) throw error;
    },

    async deleteSemester(id: string) {
        const { error } = await supabase.from('semesters').delete().eq('id', id);
        if (error) throw error;
    },

    // Assignments
    // ✅ AOU 2.0: نستخدم RPC get_assignments_for_caller الذي يُخفي correctAnswer عن الطلاب
    //    على السيرفر. الطلاب يستلمون الأسئلة فقط بدون الإجابات.
    async getAssignments() {
        const { data, error } = await supabase.rpc('get_assignments_for_caller', {
            p_course_id: null,
            p_semester_id: null
        });
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];

        return rows.map((a: any) => ({
            id: a.id,
            courseId: a.course_id,
            semesterId: a.semester_id,
            title: a.title,
            subtitle: a.subtitle,
            type: a.type,
            deadline: a.deadline,
            startTime: a.start_time,
            questions: a.questions || [],
            showResults: a.show_results,
            totalMarks: a.total_marks,
            createdAt: a.created_at
        })) as Assignment[];
    },

    async updateAssignment(id: string, assignment: Assignment) {
        const payload = {
            id: assignment.id,
            course_id: assignment.courseId,
            semester_id: assignment.semesterId,
            title: assignment.title,
            subtitle: assignment.subtitle,
            type: assignment.type,
            deadline: assignment.deadline,
            start_time: assignment.startTime || null,
            questions: assignment.questions || [],
            show_results: assignment.showResults ?? true,
            total_marks: assignment.totalMarks,
            created_at: assignment.createdAt
        };
        const { error } = await supabase.from('assignments').update(payload).eq('id', id);
        if (error) throw error;
    },

    async createAssignment(assignment: Assignment) {
        const payload = {
            id: assignment.id,
            course_id: assignment.courseId,
            semester_id: assignment.semesterId,
            title: assignment.title,
            subtitle: assignment.subtitle,
            type: assignment.type,
            deadline: assignment.deadline,
            start_time: assignment.startTime || null,
            questions: assignment.questions || [],
            show_results: assignment.showResults ?? true,
            total_marks: assignment.totalMarks,
            created_at: assignment.createdAt
        };
        const { error } = await supabase.from('assignments').insert(payload);
        if (error) throw error;
    },

    async upsertAssignment(assignment: Assignment) {
        const payload = {
            id: assignment.id,
            course_id: assignment.courseId,
            semester_id: assignment.semesterId,
            title: assignment.title,
            subtitle: assignment.subtitle,
            type: assignment.type,
            deadline: assignment.deadline,
            start_time: assignment.startTime || null,
            questions: assignment.questions || [],
            show_results: assignment.showResults ?? true,
            total_marks: assignment.totalMarks,
            created_at: assignment.createdAt
        };
        const { error } = await supabase.from('assignments').upsert(payload);
        if (error) throw error;
    },

    async deleteAssignment(id: string) {
        const { error } = await supabase.from('assignments').delete().eq('id', id);
        if (error) throw error;
    },

    // ⚡ Targeted queries via RPC — يُخفي correctAnswer عن الطلاب على السيرفر
    async getAssignmentsByCourse(courseId: string, semesterId?: string) {
        const { data, error } = await supabase.rpc('get_assignments_for_caller', {
            p_course_id: courseId,
            p_semester_id: semesterId || null
        });
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];
        return rows.map((a: any) => ({
            id: a.id,
            courseId: a.course_id,
            semesterId: a.semester_id,
            title: a.title,
            subtitle: a.subtitle,
            type: a.type,
            deadline: a.deadline,
            startTime: a.start_time,
            questions: a.questions || [],
            showResults: a.show_results,
            totalMarks: a.total_marks,
            createdAt: a.created_at
        })) as Assignment[];
    },

    async getCourseById(courseId: string) {
        const { data, error } = await supabase.from('courses').select('*').eq('id', courseId).single();
        if (error) throw error;
        return {
            ...data,
            isRegistrationEnabled: data.is_registration_enabled,
            semesterId: data.semester_id,
            title_ar: data.title_ar || data.title,
            whatsappLink: data.whatsapp_link,
            telegramLink: data.telegram_link,
            lectureLink: data.lecture_link,
            notes: data.notes
        } as Course;
    },

    // ============================================================================
    // ✅ AOU 2.0: Server-side Autograde for Assignment Submission
    // ============================================================================
    // الطالب يرسل إجاباته → السيرفر يحسب الدرجة (لا يكشف correctAnswer)
    async submitAssignmentWithAutograde(params: {
        assignmentId: string;
        courseId: string;
        answers: string[];
        fileName?: string;
        fileUrl?: string;
    }): Promise<{ submission_id: string; grade: string | null; auto_count: number; has_manual: boolean }> {
        const { data, error } = await supabase.rpc('submit_assignment_with_autograde', {
            p_assignment_id: params.assignmentId,
            p_course_id: params.courseId,
            p_answers: params.answers,
            p_file_name: params.fileName || null,
            p_file_url: params.fileUrl || null
        });
        if (error) throw error;
        return data as any;
    },

    // ============================================================================
    // ✅ AOU 2.0+: Atomic Attendance/Participation Save (Migration 09)
    // ============================================================================
    // يحل مشكلة "اختفاء الرصد" عند العدد الكبير — كل التغييرات تُحفظ
    // في transaction واحد على السيرفر (atomic). لا فقدان بيانات مهما كان العدد.
    async saveAttendanceForCourse(courseId: string, records: Record<string, (boolean | null)[]>) {
        const { data, error } = await supabase.rpc('save_course_attendance', {
            p_course_id: courseId,
            p_records: records,
        });
        if (error) throw error;
        return data as { success: boolean; upserts: number; deletes: number; course_id: string };
    },

    async saveParticipationForCourse(courseId: string, records: Record<string, (boolean | null)[]>) {
        const { data, error } = await supabase.rpc('save_course_participation', {
            p_course_id: courseId,
            p_records: records,
        });
        if (error) throw error;
        return data as { success: boolean; upserts: number; deletes: number; course_id: string };
    },

    async getCourseAttendanceAtomic(courseId: string): Promise<AttendanceRow[]> {
        const { data, error } = await supabase.rpc('get_course_attendance', {
            p_course_id: courseId,
        });
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];
        return rows.map(r => ({
            id: '',  // ليس مطلوب للـ UI
            studentId: r.student_id,
            courseId: courseId,
            lectureIndex: r.lecture_index,
            status: r.status,
        })) as AttendanceRow[];
    },

    async getCourseParticipationAtomic(courseId: string): Promise<ParticipationRow[]> {
        const { data, error } = await supabase.rpc('get_course_participation', {
            p_course_id: courseId,
        });
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];
        return rows.map(r => ({
            id: '',
            studentId: r.student_id,
            courseId: courseId,
            lectureIndex: r.lecture_index,
            status: r.status,
        })) as ParticipationRow[];
    },

    // ============================================================================
    // ✅ AOU 2.0: Bulk RPCs لحل N+1 Queries
    // ============================================================================
    async getAllExamAttemptsForSemester(semesterId: string): Promise<ExamAttempt[]> {
        const { data, error } = await supabase.rpc('get_all_exam_attempts_for_semester', {
            p_semester_id: semesterId
        });
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];
        return rows.map(ea => ({
            id: ea.id,
            examId: ea.exam_id,
            studentId: ea.student_id,
            startedAt: ea.started_at,
            submittedAt: ea.submitted_at,
            isSubmitted: ea.is_submitted,
            totalScore: ea.total_score,
            createdAt: ea.created_at
        })) as ExamAttempt[];
    },

    async getExamExportData(semesterId: string): Promise<{
        enrollments: Enrollment[];
        exams: Exam[];
        attempts: ExamAttempt[];
    }> {
        const { data, error } = await supabase.rpc('get_exam_export_data', {
            p_semester_id: semesterId
        });
        if (error) throw error;
        const d = data as any;
        return {
            enrollments: (d?.enrollments || []).map((e: any) => ({
                id: e.id,
                studentId: e.student_id,
                courseId: e.course_id,
                enrolledAt: e.enrolled_at,
                semesterId: e.semester_id
            })) as Enrollment[],
            exams: (d?.exams || []).map((x: any) => ({
                ...x,
                courseId: x.course_id,
                semesterId: x.semester_id,
                isPublished: x.is_published,
                createdAt: x.created_at
            })) as Exam[],
            attempts: (d?.attempts || []).map((ea: any) => ({
                id: ea.id,
                examId: ea.exam_id,
                studentId: ea.student_id,
                startedAt: ea.started_at,
                submittedAt: ea.submitted_at,
                isSubmitted: ea.is_submitted,
                totalScore: ea.total_score,
                createdAt: ea.created_at
            })) as ExamAttempt[]
        };
    },

    async bulkDeleteExamQuestions(examId: string): Promise<void> {
        const { error } = await supabase.rpc('bulk_delete_exam_questions', {
            p_exam_id: examId
        });
        if (error) throw error;
    },

    async getDashboardStats(semesterId?: string): Promise<Record<string, number>> {
        const { data, error } = await supabase.rpc('get_dashboard_stats', {
            p_semester_id: semesterId || null
        });
        if (error) throw error;
        return data as Record<string, number>;
    },

    async getStudentFullData(studentId: string): Promise<{
        enrollments: any[];
        submissions: any[];
        attendance: any[];
        participation: any[];
    }> {
        const { data, error } = await supabase.rpc('get_student_full_data', {
            p_student_id: studentId
        });
        if (error) throw error;
        return data as any;
    },

    // Submissions
    async getSubmissions(studentId?: string, assignmentId?: string, excludeFileUrl: boolean = false) {
        const selectQuery = excludeFileUrl ?
            'id, assignment_id, student_id, course_id, submitted_at, answers, file_name, grade' :
            '*';

        // ✅ pagination: 200 طالب × 5 مواد × ~10 واجبات = ~10,000 submission محتمل
        const data = await fetchAllPaginated<any>(() => {
            let q = supabase.from('submissions').select(selectQuery);
            if (studentId) q = q.eq('student_id', studentId);
            if (assignmentId) q = q.eq('assignment_id', assignmentId);
            return q;
        });

        // Map snake_case to camelCase
        return (data || []).map((s: any) => ({
            id: s.id,
            assignmentId: s.assignment_id,
            studentId: s.student_id,
            courseId: s.course_id,
            submittedAt: s.submitted_at,
            answers: s.answers || [],
            fileUrl: s.file_url,
            fileName: s.file_name,
            fileBase64: undefined, // Not stored in DB
            grade: s.grade,
            manualEntry: s.manual_entry || false
        })) as Submission[];
    },

    async upsertSubmission(submission: Submission) {
        // Map camelCase to snake_case for Supabase
        const payload = {
            id: submission.id,
            assignment_id: submission.assignmentId,
            student_id: submission.studentId,
            course_id: submission.courseId,
            submitted_at: submission.submittedAt,
            answers: submission.answers || [],
            file_url: submission.fileUrl || null,
            file_name: submission.fileName,
            grade: submission.grade
        };

        // ✅ أخطاء لن تُحل بإعادة المحاولة — ارمها فوراً بدون انتظار
        const isNonRetriable = (e: any): boolean => {
            const msg = (e?.message || '').toLowerCase();
            const code = String(e?.code || '');
            if (msg.includes('jwt') || msg.includes('token') || msg.includes('unauthorized')) return true;
            if (['23505', '23503', '42501', '42503', 'pgrst301'].includes(code.toLowerCase())) return true;
            return false;
        };

        // ✅ 3 محاولات تلقائية — يحل مشكلة انقطاع الشبكة بعد خمول طويل (مثل الإجابة على 100 سؤال)
        // آمن للتكرار لأن payload.id ثابت → upsert لن ينشئ سجلاً مكرراً
        const MAX_ATTEMPTS = 3;
        const ATTEMPT_TIMEOUT = 30_000; // 30 ثانية — يتحمل إعادة تشغيل راديو الجوال
        let lastError: any;

        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            let timeoutId: ReturnType<typeof setTimeout> | undefined;

            try {
                const timeoutPromise = new Promise<never>((_, reject) => {
                    timeoutId = setTimeout(
                        () => reject(new Error('db_timeout')),
                        ATTEMPT_TIMEOUT
                    );
                });

                const upsertPromise = supabase
                    .from('submissions')
                    .upsert(payload)
                    .then(({ error }) => { if (error) throw error; });

                await Promise.race([upsertPromise, timeoutPromise]);
                return; // ✅ نجح — خرج من الـ loop
            } catch (e: any) {
                lastError = e;

                // ✅ لا تعيد المحاولة على أخطاء لن تتحسن (JWT، RLS، foreign key)
                if (isNonRetriable(e)) throw e;

                if (attempt < MAX_ATTEMPTS) {
                    // backoff: 1.5s ثم 3s
                    await new Promise(r => setTimeout(r, 1500 * attempt));
                }
            } finally {
                if (timeoutId) clearTimeout(timeoutId); // ✅ تنظيف حتى لو صار خطأ غير متوقع
            }
        }

        throw lastError; // كل المحاولات فشلت → أرسل الخطأ للـ UI
    },

    async bulkUpsertSubmissions(submissions: Submission[]) {
        const CHUNK_SIZE = 15; // دفعات صغيرة لتجنب مشكلة timeout أو حجم البيانات الضخم (Base64)
        for (let i = 0; i < submissions.length; i += CHUNK_SIZE) {
            const chunk = submissions.slice(i, i + CHUNK_SIZE);
            const payload = chunk.map(s => {
                const p: any = {
                    assignment_id: s.assignmentId,
                    student_id: s.studentId,
                    course_id: s.courseId,
                    submitted_at: s.submittedAt,
                    answers: s.answers || [],
                    file_url: s.fileUrl || null,
                    file_name: s.fileName || (s.manualEntry ? 'Manual Entry' : null),
                    grade: s.grade
                };
                if (s.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.id)) {
                    p.id = s.id;
                }
                return p;
            });

            const { error } = await supabase.from('submissions').upsert(payload, { onConflict: 'assignment_id,student_id' });
            if (error) throw error;
        }
    },

    async bulkUpdateGrades(updates: { id: string, grade: string }[]) {
        if (updates.length === 0) return;

        const { error } = await supabase.rpc('bulk_update_submission_grades', {
            p_updates: updates.map(u => ({ id: u.id, grade: u.grade }))
        });
        if (error) throw error;
    },

    async deleteSubmissionAndFile(submission: Submission) {
        // 1. Delete the file from Storage if it's a valid Storage URL
        if (submission.fileUrl && !submission.fileUrl.startsWith('data:')) {
            const { error: storageError } = await supabase.storage
                .from('assignments')
                .remove([submission.fileUrl]);
            
            if (storageError) {
                console.error('Failed to delete file from storage', storageError);
            }
        }

        // 2. Delete the record from DB
        const { error } = await supabase.from('submissions').delete().eq('id', submission.id);
        if (error) throw error;
    },

    // Legacy fallback (used in storage offline optimistic UI if any)
    async deleteSubmission(id: string) {
        const { error } = await supabase.from('submissions').delete().eq('id', id);
        if (error) throw error;
    },

    async getAttendance(studentId?: string, courseId?: string) {
        // Paginate to bypass Supabase's 1000-row server limit
        const PAGE_SIZE = 1000;
        let allData: any[] = [];
        let from = 0;
        while (true) {
            let query = supabase.from('attendance').select('*').range(from, from + PAGE_SIZE - 1);
            if (studentId) query = query.eq('student_id', studentId);
            if (courseId) query = query.eq('course_id', courseId);
            const { data, error } = await query;
            if (error) throw error;
            if (!data || data.length === 0) break;
            allData = allData.concat(data);
            if (data.length < PAGE_SIZE) break;
            from += PAGE_SIZE;
        }
        return allData.map(a => ({
            id: a.id,
            studentId: a.student_id,
            courseId: a.course_id,
            lectureIndex: a.lecture_index,
            status: a.status
        })) as AttendanceRow[];
    },

    async upsertAttendance(record: AttendanceRow) {
        const payload = {
            course_id: record.courseId,
            student_id: record.studentId,
            lecture_index: record.lectureIndex,
            status: record.status
        };

        // Note: we don't pass ID for upsert on unique constraint unless we know it.
        // We rely on unique(course_id, student_id, lecture_index).

        const { error } = await supabase.from('attendance').upsert(payload, { onConflict: 'course_id,student_id,lecture_index' });
        if (error) console.error('Attendance Upsert Error:', error);
    },

    // Participation (mirrors Attendance structure)
    async getParticipation(studentId?: string, courseId?: string) {
        // Paginate to bypass Supabase's 1000-row server limit
        const PAGE_SIZE = 1000;
        let allData: any[] = [];
        let from = 0;
        while (true) {
            let query = supabase.from('participation').select('*').range(from, from + PAGE_SIZE - 1);
            if (studentId) query = query.eq('student_id', studentId);
            if (courseId) query = query.eq('course_id', courseId);
            const { data, error } = await query;
            if (error) throw error;
            if (!data || data.length === 0) break;
            allData = allData.concat(data);
            if (data.length < PAGE_SIZE) break;
            from += PAGE_SIZE;
        }
        return allData.map(p => ({
            id: p.id,
            studentId: p.student_id,
            courseId: p.course_id,
            lectureIndex: p.lecture_index,
            status: p.status
        })) as ParticipationRow[];
    },

    async upsertParticipation(record: ParticipationRow) {
        const payload = {
            course_id: record.courseId,
            student_id: record.studentId,
            lecture_index: record.lectureIndex,
            status: record.status
        };

        const { error } = await supabase.from('participation').upsert(payload, { onConflict: 'course_id,student_id,lecture_index' });
        if (error) console.error('Participation Upsert Error:', error);
    },

    async deleteAttendance(courseId: string, studentId: string, lectureIndex: number) {
        const { error } = await supabase
            .from('attendance')
            .delete()
            .eq('course_id', courseId)
            .eq('student_id', studentId)
            .eq('lecture_index', lectureIndex);
        if (error) console.error('Attendance Delete Error:', error);
    },

    async bulkUpsertAttendance(records: AttendanceRow[]) {
        if (records.length === 0) return;
        // Supabase rejects upserts larger than 500 rows — chunk to be safe
        const CHUNK = 400;
        for (let i = 0; i < records.length; i += CHUNK) {
            const chunk = records.slice(i, i + CHUNK);
            const payload = chunk.map(r => ({
                course_id: r.courseId,
                student_id: r.studentId,
                lecture_index: r.lectureIndex,
                status: r.status
            }));
            const { error } = await supabase.from('attendance').upsert(payload, { onConflict: 'course_id,student_id,lecture_index' });
            if (error) throw error;
        }
    },

    async bulkDeleteAttendance(courseId: string, studentId: string, lectureIndices: number[]) {
        if (lectureIndices.length === 0) return;
        const { error } = await supabase
            .from('attendance')
            .delete()
            .eq('course_id', courseId)
            .eq('student_id', studentId)
            .in('lecture_index', lectureIndices);
        if (error) console.error('Bulk Attendance Delete Error:', error);
    },

    async deleteParticipation(courseId: string, studentId: string, lectureIndex: number) {
        const { error } = await supabase
            .from('participation')
            .delete()
            .eq('course_id', courseId)
            .eq('student_id', studentId)
            .eq('lecture_index', lectureIndex);
        if (error) console.error('Participation Delete Error:', error);
    },

    async bulkUpsertParticipation(records: ParticipationRow[]) {
        if (records.length === 0) return;
        // Supabase rejects upserts larger than 500 rows — chunk to be safe
        const CHUNK = 400;
        for (let i = 0; i < records.length; i += CHUNK) {
            const chunk = records.slice(i, i + CHUNK);
            const payload = chunk.map(r => ({
                course_id: r.courseId,
                student_id: r.studentId,
                lecture_index: r.lectureIndex,
                status: r.status
            }));
            const { error } = await supabase.from('participation').upsert(payload, { onConflict: 'course_id,student_id,lecture_index' });
            if (error) throw error;
        }
    },

    async bulkDeleteParticipation(courseId: string, studentId: string, lectureIndices: number[]) {
        if (lectureIndices.length === 0) return;
        const { error } = await supabase
            .from('participation')
            .delete()
            .eq('course_id', courseId)
            .eq('student_id', studentId)
            .in('lecture_index', lectureIndices);
        if (error) console.error('Bulk Participation Delete Error:', error);
    },

    // ============================================
    // University ID Registry Methods (Cloud-Only)
    // ============================================

    // Check if university ID is valid and available
    async checkUniversityId(universityId: string) {
        const uid = universityId.trim();

        // ✅ أمان: RPC آمن لا يكشف السجل كاملاً للزوار (يمنع سحب كل الأرقام/الأسماء).
        //    يرجّع فقط { exists, is_used } للرقم المطلوب بالضبط.
        //    fallback للاستعلام المباشر إذا لم تُطبَّق migration 33 بعد.
        try {
            const { data, error } = await supabase.rpc('check_university_id_available', { p_university_id: uid });
            if (error) throw error;
            if (data && typeof data === 'object') {
                const d: any = data;
                return { exists: d.exists ?? false, isUsed: d.is_used ?? d.isUsed ?? false };
            }
        } catch (e: any) {
            const msg = typeof e?.message === 'string' ? e.message.toLowerCase() : '';
            const isMissing = e?.code === 'PGRST202' || msg.includes('does not exist') || msg.includes('not found') || msg.includes('function');
            if (!isMissing) {
                console.warn('check_university_id_available failed, falling back:', e?.message || e);
            }
            // غير موجودة بعد → fallback أدناه
        }

        const { data, error } = await supabase
            .from('allowed_students')
            .select('*')
            .eq('university_id', uid)
            .single();

        if (error && error.code !== 'PGRST116') {
            console.error('University ID Check Error:', error);
            return null;
        }

        if (!data) return { exists: false };

        return {
            exists: true,
            isUsed: data.is_used,
            id: data.id,
            name: data.name
        };
    },

    // Mark university ID as used after successful signup
    async markUniversityIdAsUsed(universityId: string, userId: string) {
        const { error } = await supabase
            .from('allowed_students')
            .update({
                is_used: true,
                used_at: new Date().toISOString(),
                used_by: userId
            })
            .eq('university_id', universityId.trim());

        if (error) {
            console.error('Mark ID as Used Error:', error);
            throw error;
        }
    },

    // Get all allowed students (with search and filter)
    async getAllowedStudents(searchQuery?: string, filter?: 'all' | 'available' | 'used') {
        // ✅ pagination: سجل الأرقام الجامعية قد يتجاوز 1000 صف → كان يُقتطع صامتاً
        const data = await fetchAllPaginated<any>(() => {
            let query = supabase.from('allowed_students').select('*');

            // Apply filter
            if (filter === 'available') {
                query = query.eq('is_used', false);
            } else if (filter === 'used') {
                query = query.eq('is_used', true);
            }

            // Apply search
            if (searchQuery && searchQuery.trim()) {
                query = query.or(`university_id.ilike.%${searchQuery.trim()}%,name.ilike.%${searchQuery.trim()}%`);
            }

            return query.order('created_at', { ascending: false });
        });

        return data.map((item: any) => ({
            id: item.id,
            universityId: item.university_id,
            name: item.name,
            isUsed: item.is_used,
            usedAt: item.used_at,
            usedBy: item.used_by,
            createdAt: item.created_at
        }));
    },

    // Add single allowed student
    async addAllowedStudent(universityId: string, name: string) {
        const { data, error } = await supabase
            .from('allowed_students')
            .insert({
                university_id: universityId.trim(),
                name: name.trim(),
                is_used: false
            })
            .select()
            .single();

        if (error) {
            console.error('Add Allowed Student Error:', error);
            throw error;
        }

        return {
            id: data.id,
            universityId: data.university_id,
            name: data.name,
            isUsed: data.is_used,
            createdAt: data.created_at
        };
    },

    // Bulk add allowed students (from Excel)
    async bulkAddAllowedStudents(students: { universityId: string; name: string }[]) {
        const records = students.map(s => ({
            university_id: s.universityId.trim(),
            name: s.name.trim(),
            is_used: false
        }));

        const { data, error } = await supabase
            .from('allowed_students')
            .upsert(records, {
                onConflict: 'university_id',
                ignoreDuplicates: false
            })
            .select();

        if (error) {
            console.error('Bulk Add Error:', error);
            throw error;
        }

        return data || [];
    },

    // Update allowed student (name only if not used, both if not used)
    async updateAllowedStudent(id: string, updates: { universityId?: string; name?: string }, isUsed: boolean) {
        const updateData: any = {};

        // Always allow name updates
        if (updates.name !== undefined) {
            updateData.name = updates.name.trim();
        }

        // Only allow universityId updates if not used
        if (!isUsed && updates.universityId !== undefined) {
            updateData.university_id = updates.universityId.trim();
        }

        const { error } = await supabase
            .from('allowed_students')
            .update(updateData)
            .eq('id', id);

        if (error) {
            console.error('Update Allowed Student Error:', error);
            throw error;
        }
    },

    // Hard Delete allowed student (Cascade to profile if used)
    async deleteAllowedStudent(id: string) {
        const { error } = await supabase.rpc('hard_delete_registry_entry', { p_entry_id: id });

        if (error) {
            console.error('Hard Delete Allowed Student Error:', error);
            throw error;
        }
    },

    // Get registry stats
    async getRegistryStats() {
        // ✅ count queries (head: true) — لا تنقل صفوفاً (Egress أقل) ولا تُقتطع عند 1000
        const [totalRes, usedRes] = await Promise.all([
            supabase.from('allowed_students').select('*', { count: 'exact', head: true }),
            supabase.from('allowed_students').select('*', { count: 'exact', head: true }).eq('is_used', true),
        ]);

        if (totalRes.error || usedRes.error) {
            console.error('Get Stats Error:', totalRes.error || usedRes.error);
            return { total: 0, available: 0, used: 0 };
        }

        const total = totalRes.count ?? 0;
        const used = usedRes.count ?? 0;
        const available = total - used;

        return { total, available, used };
    },

    // ============================================
    // EXAM SYSTEM Methods
    // ============================================

    // --- Exams ---
    async getExams() {
        const { data, error } = await supabase.from('exams').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        return (data || []).map(e => ({
            id: e.id,
            courseId: e.course_id,
            semesterId: e.semester_id,
            title: e.title,
            startAt: e.start_at,
            endAt: e.end_at,
            totalMarks: e.total_marks,
            isPublished: e.is_published,
            isResultsReleased: e.is_results_released,
            createdAt: e.created_at
        })) as Exam[];
    },

    // ⚡ Student-optimized: fetch only published exams (skips drafts)
    async getPublishedExams() {
        const { data, error } = await supabase
            .from('exams').select('*')
            .eq('is_published', true)
            .order('start_at', { ascending: false });
        if (error) throw error;
        return (data || []).map(e => ({
            id: e.id,
            courseId: e.course_id,
            semesterId: e.semester_id,
            title: e.title,
            startAt: e.start_at,
            endAt: e.end_at,
            totalMarks: e.total_marks,
            isPublished: e.is_published,
            isResultsReleased: e.is_results_released,
            createdAt: e.created_at
        })) as Exam[];
    },

    async upsertExam(exam: Exam) {
        const payload: any = {
            course_id: exam.courseId,
            semester_id: exam.semesterId,
            title: exam.title,
            start_at: exam.startAt,
            end_at: exam.endAt,
            total_marks: exam.totalMarks || 50,
            is_published: exam.isPublished || false,
            is_results_released: exam.isResultsReleased || false
        };
        if (exam.id && /^[0-9a-f]{8}-/i.test(exam.id)) payload.id = exam.id;

        const { data, error } = await supabase.from('exams').upsert(payload).select().single();
        if (error) throw error;
        return {
            id: data.id,
            courseId: data.course_id,
            semesterId: data.semester_id,
            title: data.title,
            startAt: data.start_at,
            endAt: data.end_at,
            totalMarks: data.total_marks,
            isPublished: data.is_published,
            isResultsReleased: data.is_results_released,
            createdAt: data.created_at
        } as Exam;
    },

    async deleteExam(examId: string) {
        const { error } = await supabase.from('exams').delete().eq('id', examId);
        if (error) throw error;
    },

    async publishExam(examId: string, publish: boolean) {
        const { error } = await supabase.from('exams').update({ is_published: publish }).eq('id', examId);
        if (error) throw error;
    },

    async releaseExamResults(examId: string) {
        const { error } = await supabase.from('exams').update({ is_results_released: true }).eq('id', examId);
        if (error) throw error;
    },

    // --- Exam Questions ---
    async getExamQuestions(examId: string) {
        const { data, error } = await supabase
            .from('exam_questions')
            .select('*, exam_options(*)')
            .eq('exam_id', examId)
            .order('order_index', { ascending: true });
        if (error) throw error;
        return (data || []).map(q => ({
            id: q.id,
            examId: q.exam_id,
            type: q.type,
            questionText: q.question_text,
            marks: q.marks,
            orderIndex: q.order_index,
            matrixRows: q.matrix_rows,
            matrixAnswers: q.matrix_answers,
            createdAt: q.created_at,
            options: (q.exam_options || []).map((o: any) => ({
                id: o.id,
                questionId: o.question_id,
                optionText: o.option_text,
                isCorrect: o.is_correct,
                orderIndex: o.order_index
            })).sort((a: ExamOption, b: ExamOption) => a.orderIndex - b.orderIndex)
        })) as ExamQuestion[];
    },

    /**
     * للطلاب فقط: يُرجع الأسئلة بدون is_correct أو matrix_answers
     * ✅ AOU 2.0+: السيرفر يحجب الإجابات الصحيحة على مستوى DB (RPC)
     *    قبل ذلك كان is_correct يصل في Network response ويُحجب client-side فقط (ثغرة)
     *    بعد migration 15: exam_questions/exam_options RLS تمنع SELECT المباشر للطلاب
     */
    async getExamQuestionsForStudent(examId: string) {
        const { data, error } = await supabase.rpc('get_exam_questions_for_student', {
            p_exam_id: examId
        });
        if (error) throw error;
        const rows: any[] = Array.isArray(data) ? data : [];
        return rows.map((q: any) => ({
            id: q.id,
            examId: q.exam_id,
            type: q.type,
            questionText: q.question_text,
            marks: q.marks,
            orderIndex: q.order_index,
            matrixRows: q.matrix_rows,
            matrixAnswers: undefined,
            createdAt: q.created_at,
            options: (q.exam_options || []).map((o: any) => ({
                id: o.id,
                questionId: o.question_id,
                optionText: o.option_text,
                isCorrect: undefined,
                orderIndex: o.order_index
            })).sort((a: any, b: any) => a.orderIndex - b.orderIndex)
        })) as ExamQuestion[];
    },

    /**
     * نتائج اختبار الطالب بعد الإعلان — RPC آمن:
     *   - يُحقّق من is_results_released + المحاولة مسلّمة على السيرفر.
     *   - يُرجع المحاولة + الأسئلة (مع الإجابات الصحيحة) + إجابات الطالب.
     * يستبدل النداء المباشر على exam_questions الذي يفشل تحت RLS الجديد.
     */
    async getExamResultsForStudent(examId: string) {
        const { data, error } = await supabase.rpc('get_exam_results_for_student', {
            p_exam_id: examId
        });
        if (error) throw error;
        const payload: any = data || {};

        const attemptRaw: any = payload.attempt;
        const attempt: ExamAttempt | null = attemptRaw ? {
            id: attemptRaw.id,
            examId: attemptRaw.exam_id,
            studentId: attemptRaw.student_id,
            startedAt: attemptRaw.started_at,
            submittedAt: attemptRaw.submitted_at,
            totalScore: attemptRaw.total_score,
            isSubmitted: attemptRaw.is_submitted,
            createdAt: attemptRaw.created_at
        } as ExamAttempt : null;

        const questionsRaw: any[] = Array.isArray(payload.questions) ? payload.questions : [];
        const questions: ExamQuestion[] = questionsRaw.map((q: any) => ({
            id: q.id,
            examId: q.exam_id,
            type: q.type,
            questionText: q.question_text,
            marks: q.marks,
            orderIndex: q.order_index,
            matrixRows: q.matrix_rows,
            matrixAnswers: q.matrix_answers,
            createdAt: q.created_at,
            options: (q.exam_options || []).map((o: any) => ({
                id: o.id,
                questionId: o.question_id,
                optionText: o.option_text,
                isCorrect: o.is_correct,
                orderIndex: o.order_index
            })).sort((a: ExamOption, b: ExamOption) => a.orderIndex - b.orderIndex)
        })) as ExamQuestion[];

        const answersRaw: any[] = Array.isArray(payload.answers) ? payload.answers : [];
        const answers: ExamAnswer[] = answersRaw.map((a: any) => ({
            id: a.id,
            attemptId: a.attempt_id,
            questionId: a.question_id,
            selectedOptionId: a.selected_option_id,
            essayAnswer: a.essay_answer,
            matrixSelections: a.matrix_selections,
            isCorrect: a.is_correct,
            awardedMarks: a.awarded_marks,
            createdAt: a.created_at
        })) as ExamAnswer[];

        return { attempt, questions, answers };
    },

    async upsertExamQuestion(q: ExamQuestion) {
        const payload: any = {
            exam_id: q.examId,
            type: q.type,
            question_text: q.questionText,
            marks: q.marks,
            order_index: q.orderIndex || 0,
            matrix_rows: q.matrixRows || null,
            matrix_answers: q.matrixAnswers || null
        };
        if (q.id && /^[0-9a-f]{8}-/i.test(q.id)) payload.id = q.id;

        const { data, error } = await supabase.from('exam_questions').upsert(payload).select().single();
        if (error) throw error;
        return { ...q, id: data.id } as ExamQuestion;
    },

    async deleteExamQuestion(questionId: string) {
        const { error } = await supabase.from('exam_questions').delete().eq('id', questionId);
        if (error) throw error;
    },

    // --- Exam Options ---
    async upsertExamOption(opt: ExamOption) {
        const payload: any = {
            question_id: opt.questionId,
            option_text: opt.optionText,
            is_correct: opt.isCorrect,
            order_index: opt.orderIndex || 0
        };
        if (opt.id && /^[0-9a-f]{8}-/i.test(opt.id)) payload.id = opt.id;

        const { data, error } = await supabase.from('exam_options').upsert(payload).select().single();
        if (error) throw error;
        return { ...opt, id: data.id } as ExamOption;
    },

    async deleteExamOption(optionId: string) {
        const { error } = await supabase.from('exam_options').delete().eq('id', optionId);
        if (error) throw error;
    },

    async deleteExamOptionsByQuestion(questionId: string) {
        const { error } = await supabase.from('exam_options').delete().eq('question_id', questionId);
        if (error) throw error;
    },

    // --- Exam Attempts ---
    async getExamAttempts(examId?: string) {
        let query = supabase.from('exam_attempts').select('*');
        if (examId) query = query.eq('exam_id', examId);
        const { data, error } = await query;
        if (error) throw error;
        return (data || []).map(a => ({
            id: a.id,
            examId: a.exam_id,
            studentId: a.student_id,
            startedAt: a.started_at,
            submittedAt: a.submitted_at,
            totalScore: a.total_score,
            isSubmitted: a.is_submitted,
            createdAt: a.created_at
        })) as ExamAttempt[];
    },

    async getAttemptsByStudent(studentId: string) {
        let query = supabase.from('exam_attempts').select('*').eq('student_id', studentId);
        const { data, error } = await query;
        if (error) throw error;
        return (data || []).map(a => ({
            id: a.id,
            examId: a.exam_id,
            studentId: a.student_id,
            startedAt: a.started_at,
            submittedAt: a.submitted_at,
            totalScore: a.total_score,
            isSubmitted: a.is_submitted,
            createdAt: a.created_at
        })) as ExamAttempt[];
    },

    async getStudentAttempt(examId: string, studentId: string) {
        const { data, error } = await supabase
            .from('exam_attempts')
            .select('*')
            .eq('exam_id', examId)
            .eq('student_id', studentId)
            .maybeSingle();
        if (error) throw error;
        if (!data) return null;
        return {
            id: data.id,
            examId: data.exam_id,
            studentId: data.student_id,
            startedAt: data.started_at,
            submittedAt: data.submitted_at,
            totalScore: data.total_score,
            isSubmitted: data.is_submitted,
            createdAt: data.created_at
        } as ExamAttempt;
    },

    async createExamAttempt(examId: string, studentId: string) {
        const { data, error } = await supabase
            .from('exam_attempts')
            .insert({ exam_id: examId, student_id: studentId })
            .select()
            .single();
        if (error) throw error;
        return {
            id: data.id,
            examId: data.exam_id,
            studentId: data.student_id,
            startedAt: data.started_at,
            submittedAt: data.submitted_at,
            totalScore: data.total_score,
            isSubmitted: data.is_submitted,
            createdAt: data.created_at
        } as ExamAttempt;
    },

    async submitExamAttempt(attemptId: string, totalScore?: number) {
        const payload: any = {
            is_submitted: true,
            submitted_at: new Date().toISOString()
        };
        if (totalScore !== undefined) payload.total_score = totalScore;

        const { error } = await supabase.from('exam_attempts').update(payload).eq('id', attemptId);
        if (error) throw error;
    },

    async submitCompleteExamRPC(attemptId: string, answers: ExamAnswer[]) {
        if (!attemptId) throw new Error('Attempt ID is required');

        // Map answers to snake_case for the RPC to handle properly
        const { error } = await supabase.rpc('submit_complete_exam', {
            p_attempt_id: attemptId,
            p_answers: answers
        });

        if (error) throw error;
    },

    async updateAttemptScore(attemptId: string, totalScore: number) {
        const { error } = await supabase.from('exam_attempts').update({ total_score: totalScore }).eq('id', attemptId);
        if (error) throw error;
    },

    // --- Exam Answers ---
    async getExamAnswers(attemptId: string) {
        const { data, error } = await supabase
            .from('exam_answers')
            .select('*')
            .eq('attempt_id', attemptId);
        if (error) throw error;
        return (data || []).map(a => ({
            id: a.id,
            attemptId: a.attempt_id,
            questionId: a.question_id,
            selectedOptionId: a.selected_option_id,
            essayAnswer: a.essay_answer,
            matrixSelections: a.matrix_selections,
            isCorrect: a.is_correct,
            awardedMarks: a.awarded_marks,
            createdAt: a.created_at
        })) as ExamAnswer[];
    },

    async upsertExamAnswer(answer: ExamAnswer) {
        const payload: any = {
            attempt_id: answer.attemptId,
            question_id: answer.questionId,
            selected_option_id: answer.selectedOptionId || null,
            essay_answer: answer.essayAnswer || null,
            matrix_selections: answer.matrixSelections || null,
            is_correct: answer.isCorrect ?? null,
            awarded_marks: answer.awardedMarks ?? null
        };
        if (answer.id && /^[0-9a-f]{8}-/i.test(answer.id)) payload.id = answer.id;

        const { data, error } = await supabase.from('exam_answers').upsert(payload).select().single();
        if (error) throw error;
        return { ...answer, id: data.id } as ExamAnswer;
    },

    async bulkUpsertExamAnswers(answers: ExamAnswer[]) {
        if (answers.length === 0) return;
        const attemptId = answers[0].attemptId;
        const { data: existing } = await supabase.from('exam_answers').select('id, question_id').eq('attempt_id', attemptId);
        const existingMap = new Map((existing || []).map((e: any) => [e.question_id, e.id]));

        const payloads = answers.map(a => ({
            id: existingMap.get(a.questionId) || a.id,
            attempt_id: a.attemptId,
            question_id: a.questionId,
            selected_option_id: a.selectedOptionId || null,
            essay_answer: a.essayAnswer || null,
            matrix_selections: a.matrixSelections || null,
            is_correct: a.isCorrect ?? null,
            awarded_marks: a.awardedMarks ?? null,
        }));

        const { error } = await supabase
            .from('exam_answers')
            .upsert(payloads);
        if (error) throw error;
    },

    async gradeExamAnswer(answerId: string, marks: number, isCorrect: boolean) {
        const { error } = await supabase.from('exam_answers').update({
            awarded_marks: marks,
            is_correct: isCorrect
        }).eq('id', answerId);
        if (error) throw error;
    },

    /**
     * ✅ AOU 2.0+: تطبيق درجات محسوبة مسبقاً دفعة واحدة (RPC apply_exam_grades).
     *    يقلّل آلاف الاستعلامات (N+1) إلى استدعاء واحد عند إصدار/احتساب النتائج.
     *    المنطق الحسابي يبقى في العميل — الـ RPC يطبّق فقط (لا اختلاف في النتائج).
     *    يرمي خطأ PGRST202 إن لم تكن الـ RPC مطبَّقة بعد → المُستدعي يستخدم fallback.
     */
    async applyExamGrades(
        examId: string,
        answerGrades: { id: string; awarded_marks: number; is_correct: boolean }[],
        attemptScores: { id: string; total_score: number }[]
    ) {
        const { error } = await supabase.rpc('apply_exam_grades', {
            p_exam_id: examId,
            p_answer_grades: answerGrades,
            p_attempt_scores: attemptScores
        });
        if (error) throw error;
    },

    // --- Exam Exceptions ---
    async getExamExceptions(examId: string) {
        const { data, error } = await supabase
            .from('exam_exceptions')
            .select('*')
            .eq('exam_id', examId);
        if (error) throw error;
        return (data || []).map(e => ({
            id: e.id,
            examId: e.exam_id,
            studentId: e.student_id,
            extendedUntil: e.extended_until,
            createdAt: e.created_at
        })) as ExamException[];
    },

    async getStudentExceptions(studentId: string) {
        const { data, error } = await supabase
            .from('exam_exceptions')
            .select('*')
            .eq('student_id', studentId);
        if (error) throw error;
        return (data || []).map(e => ({
            id: e.id,
            examId: e.exam_id,
            studentId: e.student_id,
            extendedUntil: e.extended_until,
            createdAt: e.created_at
        })) as ExamException[];
    },

    async upsertExamException(exception: ExamException) {
        const payload: any = {
            exam_id: exception.examId,
            student_id: exception.studentId,
            extended_until: exception.extendedUntil
        };
        if (exception.id && /^[0-9a-f]{8}-/i.test(exception.id)) payload.id = exception.id;

        const { error } = await supabase.from('exam_exceptions').upsert(payload, { onConflict: 'exam_id,student_id' });
        if (error) throw error;
    },

    async deleteExamException(exceptionId: string) {
        const { error } = await supabase.from('exam_exceptions').delete().eq('id', exceptionId);
        if (error) throw error;
    },

    // ============================================
    // TRANSCRIPT SYSTEM Methods
    // ============================================

    async getSemesterTranscripts(studentId?: string) {
        let query = supabase.from('semester_transcripts').select('*').order('released_at', { ascending: true });
        if (studentId) query = query.eq('student_id', studentId);
        const { data, error } = await query;
        if (error) throw error;
        return (data || []).map(t => ({
            id: t.id,
            studentId: t.student_id,
            semesterId: t.semester_id,
            semesterNameSnapshot: t.semester_name_snapshot,
            semesterAverage: t.semester_average ? parseFloat(t.semester_average) : undefined,
            releasedAt: t.released_at,
            createdAt: t.created_at
        })) as SemesterTranscript[];
    },

    async getTranscriptCourses(transcriptId: string) {
        const { data, error } = await supabase
            .from('transcript_courses')
            .select('*')
            .eq('transcript_id', transcriptId);
        if (error) throw error;
        return (data || []).map(c => ({
            id: c.id,
            transcriptId: c.transcript_id,
            courseId: c.course_id,
            courseNameSnapshot: c.course_name_snapshot,
            attendanceScore: c.attendance_score,
            participationScore: c.participation_score,
            assignmentsScore: c.assignments_score,
            examScore: c.exam_score,
            finalScore: c.final_score,
            percentage: c.percentage ? parseFloat(c.percentage as any) : 0,
            createdAt: c.created_at
        })) as TranscriptCourse[];
    },

    // Release semester: compute scores and create snapshots
    async releaseSemester(semesterId: string, semesterName: string) {
        // ✅ توحيد الدرجات: الكشوف تُحسب الآن بنفس مصدر الدرجات الحيّة
        //    (RPC compute_all_grades_for_course) — توزيع مخصّص + النهائي من course_final_grades.
        //    قبلُ: كان يحسب client-side بصيغة ثابتة 20/10/20/50 ويأخذ النهائي من exam_attempts،
        //    فيختلف عمّا يراه الطالب لحظيًّا. الآن: مصدر حقيقة واحد، والحساب على الخادم (أخف على الجوال).
        //    ملاحظة: استخدم "فحص ما قبل النشر" (يحذّر من الدرجات النهائية الناقصة) قبل الإصدار.
        const enrollments = await fetchAllPaginated<any>(() => supabase
            .from('enrollments')
            .select('student_id, course_id')
            .eq('semester_id', semesterId)
        );

        const studentCourses: Record<string, string[]> = {};
        const courseIdSet = new Set<string>();
        enrollments.forEach(e => {
            if (!studentCourses[e.student_id]) studentCourses[e.student_id] = [];
            studentCourses[e.student_id].push(e.course_id);
            courseIdSet.add(e.course_id);
        });

        const courseIds = Array.from(courseIdSet);
        if (courseIds.length === 0) return;

        const courses = await fetchAllPaginated<any>(() => supabase
            .from('courses')
            .select('id, title, title_ar')
            .in('id', courseIds)
        );
        const courseName = (id: string) => {
            const c = courses.find(x => x.id === id);
            return c ? (c.title_ar || c.title) : id;
        };

        // درجات كل مادة عبر RPC الرسمي (يطبّق التوزيع الفعلي للمادة/الفصل ويأخذ النهائي من course_final_grades)
        const gradesByCourse: Record<string, Record<string, any>> = {};
        for (const courseId of courseIds) {
            try {
                gradesByCourse[courseId] = (await supabaseService.computeAllGradesForCourse(courseId)) || {};
            } catch (e) {
                console.error(`compute grades failed for course ${courseId}:`, e);
                gradesByCourse[courseId] = {};
            }
        }

        const num = (v: any): number => {
            const n = typeof v === 'number' ? v : parseFloat(v);
            return isNaN(n) ? 0 : n;
        };

        // Process each student
        for (const [studentId, studentCourseIds] of Object.entries(studentCourses)) {
            // Check if transcript already exists
            const existing = await supabase
                .from('semester_transcripts')
                .select('id')
                .eq('student_id', studentId)
                .eq('semester_id', semesterId)
                .maybeSingle();
            if (existing.error) throw existing.error;

            if (existing.data) {
                const { error: deleteCoursesErr } = await supabase
                    .from('transcript_courses')
                    .delete()
                    .eq('transcript_id', existing.data.id);
                if (deleteCoursesErr) throw deleteCoursesErr;

                const { error: deleteTranscriptErr } = await supabase
                    .from('semester_transcripts')
                    .delete()
                    .eq('id', existing.data.id);
                if (deleteTranscriptErr) throw deleteTranscriptErr;
            }

            const courseScores: { courseId: string; name: string; att: number; part: number; assign: number; exam: number | null; final: number; pct: number }[] = [];

            for (const courseId of studentCourseIds) {
                const g: any = gradesByCourse[courseId]?.[studentId] || {};

                const attScore = Math.round(num(g?.attendance?.earned));
                const partScore = Math.round(num(g?.participation?.earned));
                const assignScore = Math.round(num(g?.assignments?.earned));
                // النهائي = مكوّن "final" من الـ RPC (course_final_grades مقصوصاً على سقف scheme)
                const examScore = Math.round(num(g?.final?.earned));

                const totalEarned = num(g?.total?.earned);
                const totalMax = num(g?.total?.max);
                const finalScore = Math.round(totalEarned);
                // نسبة مئوية حقيقية 0-100 مهما كانت الدرجة الكلية للفصل (افتراضي 100 = نفس السلوك القديم)
                const pct = totalMax > 0 ? Math.round((totalEarned / totalMax) * 10000) / 100 : 0;

                courseScores.push({
                    courseId,
                    name: courseName(courseId),
                    att: attScore,
                    part: partScore,
                    assign: assignScore,
                    exam: examScore,
                    final: finalScore,
                    pct
                });
            }

            // Calculate semester average (متوسط النسب المئوية — قابل للمقارنة عبر فصول بدرجات كلية مختلفة)
            const semAvg = courseScores.length > 0
                ? courseScores.reduce((sum, c) => sum + c.pct, 0) / courseScores.length
                : 0;

            // Insert semester transcript
            const { data: transcript, error: tErr } = await supabase
                .from('semester_transcripts')
                .insert({
                    student_id: studentId,
                    semester_id: semesterId,
                    semester_name_snapshot: semesterName,
                    semester_average: Math.round(semAvg * 100) / 100
                })
                .select()
                .single();

            if (tErr) {
                console.error('Transcript insert error for student', studentId, ':', tErr);
                throw new Error(`Transcript insert failed: ${tErr.message}`);
            }

            // Insert transcript courses
            if (courseScores.length > 0) {
                const coursesPayload = courseScores.map(c => ({
                    transcript_id: transcript.id,
                    course_id: c.courseId,
                    course_name_snapshot: c.name,
                    attendance_score: c.att,
                    participation_score: c.part,
                    assignments_score: c.assign,
                    exam_score: c.exam,
                    final_score: c.final,
                    percentage: c.pct
                }));
                const { error: cErr } = await supabase.from('transcript_courses').insert(coursesPayload);
                if (cErr) {
                    console.error('Transcript courses insert error:', cErr);
                    throw new Error(`Transcript courses insert failed: ${cErr.message}`);
                }
            }
        }
    },

    // Delete a released semester transcript
    async deleteSemesterTranscript(semesterId: string) {
        // Delete all transcripts for this semester (cascade will handle courses)
        const { error } = await supabase
            .from('semester_transcripts')
            .delete()
            .eq('semester_id', semesterId);
        if (error) throw error;
    },

    // Check if a semester has been released
    async isSemesterReleased(semesterId: string) {
        const { data, error } = await supabase
            .from('semester_transcripts')
            .select('id')
            .eq('semester_id', semesterId)
            .limit(1);
        if (error) return false;
        return (data || []).length > 0;
    },

    // Get full transcript for a student (all released semesters)
    async getFullTranscript(studentId: string) {
        const transcripts = await this.getSemesterTranscripts(studentId);
        if (transcripts.length === 0) return [];

        // ✅ استعلام واحد بدل N (كان يجلب مواد كل فصل على حدة)
        const transcriptIds = transcripts.map(t => t.id);
        const rows = await fetchAllPaginated<any>(() =>
            supabase.from('transcript_courses').select('*').in('transcript_id', transcriptIds)
        );

        const byTranscript: Record<string, TranscriptCourse[]> = {};
        rows.forEach(c => {
            const mapped: TranscriptCourse = {
                id: c.id,
                transcriptId: c.transcript_id,
                courseId: c.course_id,
                courseNameSnapshot: c.course_name_snapshot,
                attendanceScore: c.attendance_score,
                participationScore: c.participation_score,
                assignmentsScore: c.assignments_score,
                examScore: c.exam_score,
                finalScore: c.final_score,
                percentage: c.percentage ? parseFloat(c.percentage as any) : 0,
                createdAt: c.created_at
            } as TranscriptCourse;
            if (!byTranscript[c.transcript_id]) byTranscript[c.transcript_id] = [];
            byTranscript[c.transcript_id].push(mapped);
        });

        return transcripts.map(t => ({ ...t, courses: byTranscript[t.id] || [] }));
    }
};

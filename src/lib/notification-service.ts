import { errorMessage as readErrorMessage } from "@/lib/error-message"
import { Resend } from "resend"
import { createSupabaseAdminClient } from "./supabase-admin"
import { notificationDestination } from "./notification-destination"
import { resolveAppOrigin } from "./invite-user"

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function emailDestination(link: unknown): string | null {
  const destination = notificationDestination(link)
  if (!destination || ![process.env.NEXT_PUBLIC_APP_URL, process.env.VERCEL_URL, process.env.NEXTAUTH_URL, process.env.URL].some(value => value?.trim())) return null
  try {
    return new URL(destination, resolveAppOrigin()).toString()
  } catch {
    return null
  }
}

export type NotificationCategory =
  | "due_date"
  | "grading"
  | "announcements"
  | "course_content"
  | "files"
  | "grading_policy"
  | "invitations"
  | "submissions"
  | "late_grading"

export interface SendNotificationParams {
  userId: string
  category: NotificationCategory
  title: string
  message: string
  link?: string
  metadata?: Record<string, unknown>
}

function getResendClient() {
  const key = process.env.RESEND_API_KEY || process.env.RESEND_KEY
  if (!key) return null
  return new Resend(key)
}

function getFromEmail() {
  const raw =
    process.env.NOTIFICATION_FROM_EMAIL ||
    process.env.RESEND_FROM_EMAIL ||
    process.env.EMAIL_FROM ||
    process.env.FROM_EMAIL ||
    "SkillArc <onboarding@resend.dev>"

  // Clean and strip any literal surrounding quotes, escaped quotes, or trailing whitespace
  let clean = raw.trim().replace(/^[\s"'\\]+|[\s"'\\]+$/g, "").trim()
  
  // If only email is provided (e.g. admin@lumbinitechnologies.com), wrap with SkillArc name
  if (!clean.includes("<") && clean.includes("@")) {
    clean = `SkillArc <${clean}>`
  }

  return clean || "SkillArc <onboarding@resend.dev>"
}

export interface DispatchResult {
  pushEnabled: boolean
  emailEnabled: boolean
  emailSent: boolean
  pushSaved?: boolean
  emailError?: string
  recipientEmail?: string
}

/**
 * Dispatches a notification via both in-app and email channels
 * strictly based on user's notification preferences.
 */
export async function dispatchNotification({
  userId,
  category,
  title,
  message,
  link,
}: SendNotificationParams): Promise<DispatchResult> {
  const admin = createSupabaseAdminClient()

  let emailEnabled = true
  let pushEnabled = true
  let userEmail: string | null = null
  let emailSent = false
  let pushSaved = false
  let emailError: string | undefined = undefined

  try {
    // 1. Fetch user's preference for this specific category
    const { data: pref, error: preferenceError } = await admin
      .from("notification_preferences")
      .select("email_enabled, push_enabled")
      .eq("user_id", userId)
      .eq("category", category)
      .maybeSingle()

    if (preferenceError) throw new Error("Notification preferences unavailable")
    if (pref) {
      emailEnabled = pref.email_enabled
      pushEnabled = pref.push_enabled
    }

    // 2. Fetch user's email address
    const { data: user, error: userError } = await admin
      .from("users")
      .select("email,is_active")
      .eq("id", userId)
      .maybeSingle()

    if (userError || user?.is_active !== true) {
      return { pushEnabled: false, emailEnabled: false, emailSent: false, emailError: "Notification recipient unavailable" }
    }
    userEmail = user.email
  } catch (err) {
    console.warn("Error reading notification preferences:", err)
    return { pushEnabled: false, emailEnabled: false, emailSent: false, emailError: "Notification preferences unavailable" }
  }

  // 3. Dispatch In-App Notification (Bell icon in Navbar)
  if (pushEnabled) {
    try {
      const payload: { user_id: string; title: string; message: string; is_read: boolean; created_at: string; link?: string } = {
        user_id: userId,
        title,
        message,
        is_read: false,
        created_at: new Date().toISOString(),
      }
      if (link) {
        payload.link = link
      }

      const { error: insertErr } = await admin.from("notifications").insert(payload)
      if (link && insertErr && ((insertErr.code === "42703" && /column [\"']?link[\"']? (?:of relation [\"']?notifications[\"']? )?does not exist/i.test(insertErr.message || "")) ||
        (insertErr.code === "PGRST204" && /could not find [\"']link[\"'] column of [\"']notifications[\"']/i.test(insertErr.message || "")))) {
        delete payload.link
        const retry = await admin.from("notifications").insert(payload)
        pushSaved = !retry.error
      } else {
        pushSaved = !insertErr
      }
    } catch (err) {
      console.warn("Failed to insert in-app notification:", err)
    }
  }

  // 4. Dispatch Email if email is enabled for this category
  if (emailEnabled && userEmail) {
    const resend = getResendClient()
    const fromEmail = getFromEmail()

    if (resend) {
      try {
        const emailLink = emailDestination(link)
        const response = await resend.emails.send({
          from: fromEmail,
          to: userEmail,
          subject: `${title} | SkillArc`,
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 32px 24px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 24px;">
              <div style="margin-bottom: 24px; display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 20px; font-weight: 900; color: #E57D37; letter-spacing: -0.5px;">SkillArc</span>
              </div>
              <h2 style="font-size: 18px; font-weight: 800; color: #0f172a; margin-bottom: 12px; line-height: 1.4;">${escapeHtml(title)}</h2>
              <p style="font-size: 14px; color: #475569; line-height: 1.6; margin-bottom: 24px;">${escapeHtml(message)}</p>
              ${
                emailLink
                  ? `<div style="margin-bottom: 28px;"><a href="${escapeHtml(emailLink)}" style="display: inline-block; background: #E57D37; color: #ffffff; padding: 12px 24px; border-radius: 12px; text-decoration: none; font-size: 13px; font-weight: 700;">Open in Dashboard →</a></div>`
                  : ""
              }
              <hr style="border: none; border-top: 1px solid #f1f5f9; margin: 24px 0;" />
              <p style="font-size: 11px; color: #94a3b8; line-height: 1.5;">
                You received this email because you opted into <strong>${category.replace(/_/g, " ")}</strong> notifications in your SkillArc Account Center. You can update your preferences anytime under Account &gt; Notifications.
              </p>
            </div>
          `,
        })

        if (response.error) {
          console.warn("Resend email response error:", response.error)
          emailError = response.error.message || "Resend email delivery failed"
        } else {
          emailSent = true
        }
      } catch (err: unknown) {
        console.error("Resend email delivery exception:", readErrorMessage(err) || err)
        emailError = readErrorMessage(err) || "Resend email delivery exception"
      }
    } else {
      emailError = "Email delivery is unavailable"
    }
  }

  return {
    pushEnabled,
    emailEnabled,
    emailSent,
    pushSaved,
    emailError,
    recipientEmail: userEmail || undefined,
  }
}

/**
 * Dispatches notifications in batch to multiple users with preference filtering
 */
export async function dispatchBatchNotifications(
  userIds: string[],
  category: NotificationCategory,
  title: string,
  message: string,
  link?: string
) {
  if (!userIds || userIds.length === 0) return

  // Fire dispatches in parallel
  await Promise.allSettled(
    userIds.map((uid) =>
      dispatchNotification({
        userId: uid,
        category,
        title,
        message,
        link,
      })
    )
  )
}

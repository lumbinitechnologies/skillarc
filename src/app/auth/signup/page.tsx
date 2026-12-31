import { AuthCard, AuthLink, AuthShell } from "@/components/auth/auth-ui"

export default function SignupPage() {
  return (
    <AuthShell
      title="Request an invitation"
      description="Your administrator will send a private setup link to your registered email address."
    >
      <AuthCard className="space-y-5 text-sm leading-6 text-slate-700">
        <p>Students, parents and teaching staff can ask their institution administrator for an invitation.</p>
        <p>
          Institution administrators can contact their organization administrator. Organization administrators can
          contact the platform administrator.
        </p>
        <p>
          Already invited? Open the latest email to set your own password. If the link has expired, ask the sender
          for a new invitation.
        </p>
        <AuthLink href="/auth/login">Return to sign in</AuthLink>
      </AuthCard>
    </AuthShell>
  )
}

import { getAccount, putAccount } from "@/modules/account/server"
export const dynamic = "force-dynamic"
export function GET(request: Request) {
  return getAccount(request, "profile")
}
export function PUT(request: Request) {
  return putAccount(request, "profile")
}

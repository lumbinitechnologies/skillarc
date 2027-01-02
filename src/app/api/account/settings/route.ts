import { getAccount, putAccount } from "@/modules/account/server"
export const dynamic = "force-dynamic"
export function GET(request: Request) {
  return getAccount(request, "preferences")
}
export function PUT(request: Request) {
  return putAccount(request, "preferences")
}

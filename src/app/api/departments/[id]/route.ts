import { changeCatalog } from "@/modules/institutions/catalog"

type Route = { params: Promise<{ id: string }> }

export async function PUT(request: Request, { params }: Route) {
  return changeCatalog(request, "departments", (await params).id)
}

export async function DELETE(request: Request, { params }: Route) {
  return changeCatalog(request, "departments", (await params).id)
}

import { listDamagedStores } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json({ files: listDamagedStores() }, { headers: { "Cache-Control": "no-store" } });
}

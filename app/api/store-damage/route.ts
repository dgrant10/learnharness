import { listDamagedStores, listResettableStores, resetDamagedStoreToDefaults } from "@/src/server";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export function GET() {
	return Response.json({ files: listDamagedStores(), resettable: listResettableStores() }, { headers });
}

/** Reset a damaged settings.json to defaults. The damaged copy is kept. */
export async function POST(request: Request) {
	const body = await request.json().catch(() => null) as { action?: unknown; file?: unknown } | null;
	if (body?.action !== "reset" || typeof body.file !== "string") return Response.json({ error: "Expected { action: \"reset\", file }." }, { status: 400, headers });
	const outcome = resetDamagedStoreToDefaults(body.file);
	if (!outcome) return Response.json({ error: "Nothing to reset for that file." }, { status: 409, headers });
	return Response.json({ outcome, files: listDamagedStores(), resettable: listResettableStores() }, { headers });
}

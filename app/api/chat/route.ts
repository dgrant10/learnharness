import { handleChatRequest, iosScopedResponse } from "@/src/server";

export async function POST(req: Request) {
	return iosScopedResponse(req, () => handleChatRequest(req));
}

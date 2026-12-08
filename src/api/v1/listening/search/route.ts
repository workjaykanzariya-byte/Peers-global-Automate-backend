import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

const querySchema = z.string().trim().min(1).max(300);
const postSchema = z.object({
  uri: z.string(),
  author: z.object({
    handle: z.string().regex(/^[a-zA-Z0-9.-]+$/),
    displayName: z.string().optional(),
  }),
  record: z.object({ text: z.string(), createdAt: z.string() }),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    await requireWorkspaceContext(request, db, "analytics.read");
    const query = querySchema.parse(request.nextUrl.searchParams.get("q"));
    const url = new URL("https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts");
    url.search = new URLSearchParams({ q: query, sort: "latest", limit: "20" }).toString();

    let response: Response;
    try {
      response = await fetch(url, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new ApiError(502, "INTERNAL_ERROR", "Could not reach Bluesky. Try again in a moment.");
    }

    if (response.status === 429) {
      throw new ApiError(429, "RATE_LIMITED", "Bluesky is limiting searches. Try again later.");
    }
    if (!response.ok) {
      throw new ApiError(502, "INTERNAL_ERROR", "Bluesky could not return public search results.");
    }
    const payload = z.object({ posts: z.array(z.unknown()) }).safeParse(await response.json().catch(() => null));
    if (!payload.success) throw new ApiError(502, "INTERNAL_ERROR", "Bluesky returned an unexpected search response.");

    const posts = payload.data.posts.flatMap((value) => {
      const parsed = postSchema.safeParse(value);
      if (!parsed.success) return [];
      const post = parsed.data;
      const key = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/([a-zA-Z0-9._~:-]+)$/.exec(post.uri)?.[1];
      if (!key || key === "." || key === "..") return [];
      return [{
        id: post.uri, handle: post.author.handle, displayName: post.author.displayName ?? post.author.handle,
        text: post.record.text, createdAt: post.record.createdAt,
        url: `https://bsky.app/profile/${encodeURIComponent(post.author.handle)}/post/${encodeURIComponent(key)}`,
      }];
    });
    return apiSuccess({ posts, query }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

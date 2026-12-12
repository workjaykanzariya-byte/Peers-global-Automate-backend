import { ApiError } from "@/lib/api/response";

function cleanSetting(value = "") {
  return value.trim().replace(/^(['"])(.*)\1$/s, "$2").trim();
}

function plainDraft(raw: string) {
  let value: unknown;
  try {
    value = JSON.parse(raw)?.draft;
  } catch {
    return "";
  }
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/^[ \t]*(?:\*{3,}|-{3,}|_{3,})[ \t]*$/gm, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^#{1,6}[ \t]+/gm, "")
    .replace(/^\s*here(?: is|['’]s) [^\n.!?]*\b(?:draft|caption|post)\b[^\n.!?]*[.:!]\s*/i, "")
    .replace(/^\s*(?:draft caption|caption|draft):\s*/i, "")
    .replace(/^[ \t]*\*[ \t]+/gm, "• ")
    .replace(/\n(?:[ \t]*\n){2,}/g, "\n\n")
    .trim();
}

export async function generateCaption(
  input: { topic: string; tone: string; platform: string },
  requestId: string
) {
  const apiKey = cleanSetting(process.env.AI_API_KEY);
  const model = cleanSetting(process.env.AI_MODEL).replace(/^models\//, "") || "gemini-3.1-flash-lite";
  const validKey = /^[\x21-\x7e]+$/.test(apiKey) && !/['"]/.test(apiKey);
  if (!validKey || !/^gemini-[a-zA-Z0-9._-]+$/.test(model)) {
    console.error("Invalid Gemini configuration", {
      requestId, setting: validKey ? "AI_MODEL" : "AI_API_KEY",
    });
    throw new ApiError(503, "NOT_SUPPORTED", "AI Assistant is not configured correctly.");
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const chat = /^\[chat\]\s*/i;
  const prompt = chat.test(input.topic)
    ? input.topic.replace(chat, "")
    : "Write a social media caption about: " + input.topic;
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [
          {
            text: "You are a social media copywriter. Put only the requested answer in draft as concise, display-ready plain text. No preamble, Caption label, Markdown, dividers or explanatory outro. Use short paragraphs and numbered lines for lists. For hashtag-only requests return only space-separated hashtags. Respect the requested count. Human confirmation is required before publishing.",
          },
        ],
      },
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `Tone: ${input.tone}\nPlatform: ${input.platform}\n${prompt}`,
            },
          ],
        },
      ],
      generationConfig: {
        maxOutputTokens: 2048,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: { draft: { type: "STRING" } },
          required: ["draft"],
        },
      },
    }),
  });

  if (!res.ok) {
    console.error("Gemini generateContent failed", {
      requestId, model, status: res.status,
    });
    throw new ApiError(
      502,
      "INTERNAL_ERROR",
      `AI provider returned HTTP ${res.status}.`
    );
  }

  const aiJson = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const raw = aiJson.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("");
  const draft = plainDraft(raw ?? "");
  if (!draft) {
    throw new ApiError(502, "INTERNAL_ERROR", "AI provider returned an invalid or empty draft.");
  }

  return { draft, model };
}

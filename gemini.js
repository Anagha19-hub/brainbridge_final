require("dotenv").config();

let clientPromise;

async function getClient() {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }

  if (!clientPromise) {
    clientPromise = import("@google/genai").then(({ GoogleGenAI }) => {
      return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    });
  }

  return clientPromise;
}


async function askGemini(prompt, options = {}) {
  const ai = await getClient();
  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";

  let lastError;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const result = await ai.models.generateContent({
        model,
        contents: prompt,
        ...(options.config ? { config: options.config } : {})
      });

      const text = result.text;

      if (!text || !text.trim()) {
        throw new Error("Gemini returned an empty response.");
      }

      return text.trim();

    } catch (error) {
      lastError = error;

      const message = String(error.message || error);
      const temporary =
        message.includes("503") ||
        message.includes("UNAVAILABLE") ||
        message.includes("429") ||
        message.includes("RESOURCE_EXHAUSTED");

      if (!temporary || attempt === 3) {
        break;
      }

      await new Promise(resolve =>
        setTimeout(resolve, attempt * 2000)
      );
    }
  }

  throw new Error(
    "Gemini is temporarily busy. Please try again in a few minutes. " +
    (lastError?.message || "")
  );
}


module.exports = { askGemini };

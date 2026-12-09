import { metadata, streams, task } from "@trigger.dev/sdk";
import OpenAI from "openai";

export const progressTask = task({
  id: "browser-progress",
  run: async () => {
    for (let progress = 0; progress <= 100; progress += 10) {
      await metadata.set("progress", progress).flush();
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return { message: "Progress complete" };
  },
});

export const llmTask = task({
  id: "browser-llm",
  run: async (payload: { prompt: string }) => {
    if (typeof payload.prompt !== "string" || payload.prompt.length > 500)
      throw new Error("Prompt must be a string of at most 500 characters");
    const completion = await new OpenAI().chat.completions.create({
      model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
      messages: [{ role: "user", content: payload.prompt }],
      stream: true,
      max_completion_tokens: 300,
    });
    let text = "";
    async function* parts() {
      for await (const chunk of completion) {
        const part = chunk.choices[0]?.delta.content;
        if (part) {
          text += part;
          yield part;
        }
      }
    }
    const { waitUntilComplete } = streams.pipe("text", parts());
    await waitUntilComplete();
    return { text };
  },
});

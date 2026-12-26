import { EventSourceParserStream } from "eventsource-parser/stream";
import { z } from "zod";

import { request, ProviderError } from "./provider.js";
export { key, model, ProviderError } from "./provider.js";
function messages(system: string, context: unknown) {
  return [
    { role: "system", content: system },
    { role: "user", content: JSON.stringify(context) },
  ];
}
const planningResponse = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.enum(["tool_calls", "stop"]),
        message: z.object({
          content: z.string().trim().length(0).nullish(),
          tool_calls: z
            .array(
              z.object({
                type: z.literal("function"),
                function: z.object({
                  name: z.literal("plan_food"),
                  arguments: z.string(),
                }),
              }),
            )
            .length(1),
        }),
      }),
    )
    .length(1),
  usage: z
    .object({
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      completion_tokens_details: z
        .object({ reasoning_tokens: z.number().optional() })
        .nullish(),
    })
    .nullish(),
});
export async function requestPlan<T>(
  system: string,
  context: unknown,
  parameters: Record<string, unknown>,
  validate: (value: unknown) => T,
) {
  return request(
    "plan",
    (attempt) => ({
      messages: messages(
        system +
          (attempt === 2
            ? " Emit exactly one plan_food call matching the schema. Omit unknown optional fields."
            : ""),
        context,
      ),
      stream: false,
      reasoning_effort: "low",
      max_tokens: attempt === 1 ? 2048 : 4096,
      tools: [
        {
          type: "function",
          function: {
            name: "plan_food",
            description:
              "Return one English-only JSON plan, including all requested edits. The server executes it via Twiggy MCP.",
            parameters,
          },
        },
      ],
      tool_choice: "required",
    }),
    async (response, meter) => {
      const raw = await response.json();
      meter(raw?.usage);
      if (raw?.choices?.[0]?.finish_reason === "length")
        throw new ProviderError(
          "The planner reached its token limit. Please shorten the request.",
          "truncated",
          true,
        );
      const { choices, usage } = planningResponse.parse(raw);
      return {
        args: validate(
          JSON.parse(choices[0].message.tool_calls[0].function.arguments),
        ),
        usage: {
          input: usage?.prompt_tokens,
          output: usage?.completion_tokens,
          thinking: usage?.completion_tokens_details?.reasoning_tokens,
        },
      };
    },
  );
}
export async function narrate(
  system: string,
  choices: unknown,
  write: (text: string) => void,
) {
  return request(
    "narrate",
    () => ({
      messages: messages(system, choices),
      stream_options: { include_usage: true },
      stream: true,
      reasoning_effort: "none",
      max_tokens: 256,
    }),
    async (response, meter) => {
      if (!response.body) throw Error("Missing stream");
      const stream = response.body
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream());
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done || value.data.trim() === "[DONE]") return;
          const chunk = JSON.parse(value.data);
          meter(chunk.usage);
          if (chunk.error) throw Error("Stream interrupted");
          // Never pass reasoning_content, tool arguments or raw provider errors to the UI.
          const part = chunk.choices?.[0]?.delta?.content;
          if (typeof part === "string" && part) write(part);
        }
      } finally {
        await reader.cancel();
      }
    },
  );
}

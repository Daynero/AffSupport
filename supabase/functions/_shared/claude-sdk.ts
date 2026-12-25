/**
 * The only file that imports the Anthropic SDK (063). An `index.ts` builds the client from the
 * function's secret and hands it to pure code as a `ClaudeClient`; tests never load this file.
 *
 * Streaming (`messages.stream(...).finalMessage()`) keeps a large `max_tokens` clear of HTTP
 * timeouts. No `temperature`: the current API version rejects sampling parameters, and the
 * default adaptive thinking is what both models we call expect.
 */
import Anthropic from 'npm:@anthropic-ai/sdk@1.6.0';
import {
  ClaudeTransportError,
  type ClaudeClient,
  type ClaudeRawResult,
  type ClaudeRequest
} from './claude.ts';

/** 064: the assistant passes maxRetries 0 so every billed call is one recorded attempt. */
export function createClaudeClient(
  apiKey: string,
  options: { maxRetries?: number } = {}
): ClaudeClient {
  const anthropic = new Anthropic({ apiKey, maxRetries: options.maxRetries ?? 2, timeout: 90_000 });
  return {
    async create(request: ClaudeRequest, signal: AbortSignal): Promise<ClaudeRawResult> {
      try {
        const message = await anthropic.messages
          .stream(
            {
              model: request.model,
              max_tokens: request.maxTokens,
              system: request.cacheSystem
                ? [
                    {
                      type: 'text' as const,
                      text: request.system,
                      cache_control: { type: 'ephemeral' as const }
                    }
                  ]
                : request.system,
              messages: [
                {
                  role: 'user',
                  // With pictures the content is blocks: every picture in order, each under its
                  // label when it has one, then the question.
                  content: request.images?.length
                    ? [
                        ...request.images.flatMap(image => [
                          ...(image.label ? [{ type: 'text' as const, text: image.label }] : []),
                          {
                            type: 'image' as const,
                            source: {
                              type: 'base64' as const,
                              media_type: image.mediaType,
                              data: image.data
                            }
                          }
                        ]),
                        { type: 'text' as const, text: request.user }
                      ]
                    : request.user
                }
              ],
              output_config: {
                effort: request.effort,
                format: { type: 'json_schema', schema: request.schema }
              }
            },
            { signal }
          )
          .finalMessage();
        const text = message.content
          .flatMap(block => (block.type === 'text' ? [block.text] : []))
          .join('');
        const usage = message.usage;
        return {
          stopReason: message.stop_reason ?? null,
          text: text || null,
          usage: {
            input: usage.input_tokens ?? 0,
            output: usage.output_tokens ?? 0,
            cacheRead: usage.cache_read_input_tokens ?? 0,
            cacheWrite: usage.cache_creation_input_tokens ?? 0
          }
        };
      } catch (error) {
        // Only the HTTP status, and whether a picture is to blame, leave this file: never the
        // provider's body or the key.
        const failed = error instanceof Anthropic.APIError ? error : null;
        throw new ClaudeTransportError(
          typeof failed?.status === 'number' ? failed.status : null,
          undefined,
          /\bimage\b/iu.test(failed?.message ?? '')
        );
      }
    }
  };
}

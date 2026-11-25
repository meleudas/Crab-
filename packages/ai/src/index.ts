export {
  type AiCallRecord,
  type AiCallStatus,
  type AiErrorKind,
  type AiImage,
  type AiProvider,
  AiProviderError,
  type AiPurpose,
  type AiUsage,
  type ChatCompletion,
  type ChatMessage,
  type ChatRequest,
  type ChatTool,
  type ChatToolCall,
  type JsonCompletion,
  type JsonCompletionRequest,
  type Transcription,
  type TranscriptionRequest,
} from './provider.js';
export {
  OPENAI_DEFAULT_ADVISOR_MODEL,
  OPENAI_DEFAULT_PARSE_MODEL,
  OPENAI_DEFAULT_RECEIPT_MODEL,
  OPENAI_DEFAULT_TRANSCRIBE_MODEL,
  OPENROUTER_APP_TITLE,
  OPENROUTER_DEFAULT_ADVISOR_MODEL,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_DEFAULT_PARSE_MODEL,
  OPENROUTER_DEFAULT_SITE_URL,
  OPENROUTER_DEFAULT_VISION_MODEL,
  OPENROUTER_DEFAULT_VOICE_MODEL,
  type OpenAiConfig,
  type OpenRouterConfig,
  audioFormat,
  createOpenAiProvider,
  createOpenRouterProvider,
  extractJsonText,
  retryAfterMs,
  toBase64,
  usageFromResponse,
} from './openrouter.js';
export { type FakeChatReply, createFakeAiProvider } from './fake.js';
export { estimateAiCostUsd, openAiCostUsd } from './pricing.js';
export {
  ENTRY_PROMPT_VERSION,
  ENTRY_SCHEMA,
  ENTRY_SYSTEM_PROMPT,
  buildEntryPrompt,
} from './entry-prompt.js';
export {
  type AiEntryContext,
  type AiEntryResult,
  type ReviewField,
  amountsInText,
  isSimpleEntry,
  parseEntryWithAi,
  validateAiOutput,
} from './entry-parser.js';
export { MAX_VOICE_SECONDS, type VoiceResult, transcribeVoice, voicePrompt } from './voice.js';
export {
  EVAL_HOLDOUT,
  EVAL_PHRASES,
  evalFixture,
  evaluateParser,
  evaluateReceipts,
  evaluateSyntheticReceipts,
  SYNTHETIC_RECEIPTS,
  type EvalPhrase,
  type EvalReport,
  ADVISOR_EVAL,
  evaluateAdvisor,
  type AdvisorEvalCase,
  type AdvisorEvalQuestion,
  type AdvisorEvalReport,
  type ReceiptEvalCase,
  type ReceiptEvalReport,
} from './eval/index.js';
export {
  RECEIPT_PROMPT_VERSION,
  RECEIPT_SCHEMA,
  RECEIPT_SYSTEM_PROMPT,
  buildReceiptPrompt,
} from './receipt-prompt.js';
export {
  type ItemCategorySource,
  type ParsedReceipt,
  type ParsedReceiptItem,
  type ReceiptContext,
  type ReceiptParseResult,
  type ReceiptReviewField,
  checkReceiptShape,
  decimalToMinor,
  parseReceiptWithAi,
  validateReceipt,
} from './receipt-parser.js';
export {
  ADVISOR_CAPPED_TEXT,
  type AdvisorRunInput,
  type AdvisorRunResult,
  type AdvisorStatus,
  runAdvisor,
  withScopes,
} from './advisor/advisor.js';
export {
  ADVISOR_TOOLS,
  ADVISOR_TOOL_NAMES,
  type ToolResult,
  runTool,
  scopeText,
} from './advisor/tools.js';
export { checkGrounding, extractNumbers, type GroundingResult } from './advisor/grounding.js';
export {
  ADVISOR_PROMPT_VERSION,
  ADVISOR_SYSTEM_PROMPT,
  DIGEST_COMMENT_PROMPT_VERSION,
  DIGEST_COMMENT_SYSTEM_PROMPT,
} from './advisor/prompt.js';
export {
  type DigestCommentInput,
  type DigestCommentResult,
  digestComment,
} from './advisor/digest-comment.js';
export { scriptedAdvisorReply } from './advisor/scripted.js';
export { ADVISOR_DEMO_NOW, type AdvisorDemo, createAdvisorDemo } from './advisor/demo.js';
export {
  ADVISOR_DISABLED_TEXT,
  MAX_QUESTION_LENGTH,
  type AdvisorSessionDeps,
  type AdvisorTurn,
  askAdvisor,
} from './advisor/session.js';
export {
  DEFAULT_ATTEMPT_TIMEOUT_MS,
  DEFAULT_RETRY_BUDGET_MS,
  RETRYABLE_ERRORS,
  type RetryInfo,
  type RetryOperation,
  type RetryOptions,
  backoffDelay,
  gateProvider,
  withRetry,
} from './retry.js';

export { amountsFromWords } from './amount-words.js';
export {
  ADVISOR_REFUSAL_INJECTION,
  ADVISOR_REFUSAL_OFF_TOPIC,
  ADVISOR_REFUSAL_PROMPT_LEAK,
  DATA_HANDLING_RULES,
  MAX_ADVISOR_ANSWER,
  MAX_ENTRY_TEXT,
  UNTRUSTED_CLOSE,
  UNTRUSTED_OPEN,
  type InjectionLog,
  type InjectionLogger,
  type InjectionSignal,
  type InjectionSurface,
  type InjectionTag,
  detectInjection,
  extractUntrusted,
  hasFinanceIntent,
  leaksSystemPrompt,
  parseWrappedJson,
  reportInjection,
  sanitizeModelText,
  shouldRefuseAdvisor,
  stripDelimiterTokens,
  unwrapUntrusted,
  wrapUntrusted,
  wrapUntrustedJson,
} from './security.js';
export {
  PARSE_ENTRY_TTL_MS,
  PARSE_RECEIPT_TTL_MS,
  type AiParseCacheKey,
  type AiParseCacheLookup,
  type AiParseCacheStore,
  type AiParsePurpose,
  type CachedParseDeps,
  contentHashOfText,
  createMemoryAiParseCache,
  decodeCachedValue,
  encodeCachedValue,
  normalizeEntryText,
  parseEntryWithAiCached,
  parseReceiptWithAiCached,
  rulesVersion,
} from './parse-cache.js';

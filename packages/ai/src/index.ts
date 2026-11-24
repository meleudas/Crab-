export {
  type AiCallRecord,
  type AiCallStatus,
  type AiErrorKind,
  type AiImage,
  type AiProvider,
  AiProviderError,
  type AiPurpose,
  type AiUsage,
  type JsonCompletion,
  type JsonCompletionRequest,
  type Transcription,
  type TranscriptionRequest,
} from './provider.js';
export {
  OPENAI_DEFAULT_PARSE_MODEL,
  OPENAI_DEFAULT_RECEIPT_MODEL,
  toBase64,
  OPENAI_DEFAULT_TRANSCRIBE_MODEL,
  type OpenAiConfig,
  createOpenAiProvider,
} from './openai.js';
export { createFakeAiProvider } from './fake.js';
export { openAiCostUsd } from './pricing.js';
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

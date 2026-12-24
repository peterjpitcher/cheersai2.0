/**
 * Limits on AI writing from the create wizard. Set well above real use: they
 * stop a runaway or misused account, not a busy week.
 */

/** Posts one brand may have written or rewritten in any 24 hours. */
export const AI_DAILY_GENERATIONS_PER_BRAND = 300;

/** Posts written side by side from one browser. */
export const GENERATION_CONCURRENCY = 6;

/**
 * Output cap for one model call. A reasoning model counts its thinking in this
 * too, so it is far above the length of a post.
 */
export const AI_MAX_OUTPUT_TOKENS = 8000;

/** Longest brief notes. */
export const BRIEF_PROMPT_MAX_CHARS = 12000;

export const PROOF_POINTS_MAX = 20;
export const PROOF_POINT_MAX_CHARS = 300;

/** Longest post text sent back to be rewritten, per platform. */
export const CURRENT_COPY_MAX_CHARS = 6000;

/** The longest instruction for changing a post. */
export const MODIFIER_MAX_CHARS = 500;

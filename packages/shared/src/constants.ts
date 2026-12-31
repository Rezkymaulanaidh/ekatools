export const APP_VERSION = "0.7.0";
export const SCHEMA_VERSION = 1;
export const EKATOOLS_DIR = ".ekatools";
export const DEFAULT_PORT = 4321;
export const DEFAULT_BUDGET_TOKENS = 200000;

export const GITIGNORE_START = "# >>> ekatools >>>";
export const GITIGNORE_END = "# <<< ekatools <<<";
export const MANAGED_GITIGNORE_BLOCK = `${GITIGNORE_START}\n.ekatools/\n${GITIGNORE_END}`;

export const SESSION_TOKEN_ENV = "EKA_SESSION_TOKEN";
export const CSRF_COOKIE = "eka_csrf";
export const CSRF_HEADER = "X-EKA-CSRF";

export const CHAT_MESSAGE_MAX_LENGTH = 20_000;
export const CHAT_TITLE_MAX_LENGTH = 80;

export const PLANNING_MESSAGE_MAX_LENGTH = CHAT_MESSAGE_MAX_LENGTH;
export const PLANNING_PROMPT_MAX_LENGTH = 2_000_000;

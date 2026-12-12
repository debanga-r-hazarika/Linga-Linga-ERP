import type { LoggerService } from "@nestjs/common";

// Nest diagnostics deliberately omit arbitrary messages and stack traces: they can
// contain credentials or request data. Request details use a separate allowlist.
export class SafeNestLogger implements LoggerService {
  private write(level: string, event: string) {
    process.stdout.write(
      JSON.stringify({ time: new Date().toISOString(), level, event }) + "\n",
    );
  }
  log() {
    this.write("info", "nest.lifecycle");
  }
  warn() {
    this.write("warn", "nest.warning");
  }
  error() {
    this.write("error", "nest.error");
  }
  debug() {
    if (process.env.NODE_ENV !== "production")
      this.write("debug", "nest.debug");
  }
  verbose() {
    if (process.env.NODE_ENV !== "production")
      this.write("debug", "nest.verbose");
  }
}

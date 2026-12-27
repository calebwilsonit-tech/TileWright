/** A restricted open keeps its decision for this session. A later open can ask again. */
export class ProjectScriptTrust {
  private decision?: Promise<boolean>;

  constructor(private readonly ask: () => Promise<boolean>) {}

  async allowsScripts(hasScripts: boolean): Promise<boolean> {
    if (!hasScripts) return false;
    return this.decision ??= this.ask();
  }

  askAgain(): Promise<boolean> {
    return this.decision = this.ask();
  }
}

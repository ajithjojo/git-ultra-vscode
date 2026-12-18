declare function acquireVsCodeApi<State, Request>(): {
  postMessage(message: Request): void;
  getState(): State | undefined;
  setState(state: State): void;
};

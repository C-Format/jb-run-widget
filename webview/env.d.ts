declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
};

declare module '*.css';
/** SVG files come in as their text (esbuild's text loader). */
declare module '*.svg' {
  const text: string;
  export default text;
}

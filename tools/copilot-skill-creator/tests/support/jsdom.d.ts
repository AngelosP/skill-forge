/**
 * jsdom ships no types, and @types/jsdom would add the DOM library to every file this project
 * type-checks, letting code under src use browser globals unnoticed. The tests need only this.
 */
declare module "jsdom" {
  export class VirtualConsole {
    on(event: "jsdomError", listener: (error: Error) => void): this;
  }

  export class JSDOM {
    constructor(
      html: string,
      options: {
        url: string;
        runScripts: "outside-only" | "dangerously";
        virtualConsole: VirtualConsole;
      },
    );
    /** Typed by each test for the parts it uses. */
    readonly window: unknown;
  }
}

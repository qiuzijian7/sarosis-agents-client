export interface HtmlPreviewReferences {
    token: string;
    scriptNonce: string;
    targets: string[];
}
export declare function referenceIndexFromMessage(event: Pick<MessageEvent, "isTrusted" | "source" | "origin" | "data">, frame: Window | null, active: boolean, token: string, count: number): number | undefined;
export declare function prepareHtmlPreviewReferences(doc: Document, references: HtmlPreviewReferences): HTMLScriptElement | undefined;

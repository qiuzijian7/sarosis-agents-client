export declare function resolveHtmlReference(cwd: string, documentPath: string, href: string): Promise<{
    path: string;
    line?: number;
}>;

export declare function listMicrophones(ffmpeg?: string): Promise<string[]>;
export declare function recordMicrophone(path: string, seconds?: number, device?: string): Promise<{
    path: string;
    seconds: number;
    device: string;
}>;

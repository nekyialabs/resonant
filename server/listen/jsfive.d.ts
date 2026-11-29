// The little of jsfive (a pure JavaScript HDF5 reader) that Resonant uses to read YAMNet's weights.
declare module "jsfive" {
  export class Dataset {
    readonly shape: number[];
    readonly dtype: string;
    readonly value: ArrayLike<number>;
  }
  export class Group {
    readonly keys: string[];
    get(path: string): Group | Dataset;
  }
  export class File extends Group {
    constructor(buffer: ArrayBuffer, filename: string);
  }
}

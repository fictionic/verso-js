const encoder = new TextEncoder();

export class BufferedWriter {
  private buffer: string;
  private closed: boolean; // for guarding against write-after-close

  constructor(private writer: WritableStreamDefaultWriter) {
    this.buffer = '';
    this.closed = false;
  }

  // using arrow syntax so the methods can be passed by reference

  write = (chunk: string) => {
    if (this.closed) return;
    this.buffer += chunk;
  }

  flush = () => {
    if (this.closed) return;
    if (this.buffer.length === 0) return;
    void this.writer.write(encoder.encode(this.buffer));
    this.buffer = '';
  }

  close = () => {
    if (this.closed) return;
    this.flush()
    this.closed = true;
    void this.writer.close();
  }
};

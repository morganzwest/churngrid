'use client';
import { FileUp } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';

/** Takes one file, dropped or chosen. The real file input is underneath, so a keyboard and a phone work too. */
export function FileDrop(props: {
  /** Endings such as `.csv`. Only helps the person choose: what a file really is gets decided when it is read. */
  accept: readonly string[];
  children: ReactNode;
  title?: string;
  disabled?: boolean;
  onFile: (file: File) => void;
}) {
  const [over, setOver] = useState(false);
  // Moving over something inside counts as leaving, so the ins and outs are counted
  const depth = useRef(0);
  const give = (file: File | null | undefined) => {
    if (file && !props.disabled) props.onFile(file);
  };
  const end = () => {
    depth.current = 0;
    setOver(false);
  };
  return (
    <label
      className={over ? 'drop over' : 'drop'}
      onDragEnter={() => {
        depth.current++;
        setOver(true);
      }}
      onDragLeave={() => {
        if (--depth.current <= 0) end();
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        end();
        give(e.dataTransfer.files[0]);
      }}
    >
      <input
        type="file"
        className="sr"
        accept={props.accept.join(',')}
        disabled={props.disabled}
        onChange={(e) => {
          give(e.target.files?.[0]);
          // Choosing the same file again has to count as well
          e.target.value = '';
        }}
      />
      <FileUp className="ic lg" aria-hidden />
      <strong>{props.title ?? 'Drop a file here, or choose one'}</strong>
      <span className="muted small">{props.children}</span>
      <span className="btn" aria-hidden="true">
        Choose a file
      </span>
    </label>
  );
}

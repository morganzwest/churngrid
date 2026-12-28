'use client';
import { Button } from './button.tsx';
import { highlight, type Language } from './highlight.ts';
import { Copy } from './icons.tsx';
import { useToast } from './overlay.tsx';

function useCopy(text: string) {
  const say = useToast();
  return () =>
    navigator.clipboard.writeText(text).then(
      () => say('Copied'),
      () => say('Your browser blocked copying. Select the text and copy it instead.', 'bad'),
    );
}

/** One short value to take somewhere else. */
export function CopyText({ name, children }: { name: string; children: string }) {
  const copy = useCopy(children);
  return (
    <span className="copytext">
      <code>{children}</code>
      <Button small icon={Copy} label={`Copy ${name}`} onClick={copy} />
    </span>
  );
}

/** Code is always coloured and can always be copied (FR-8). */
export function Code(props: {
  language: Language;
  /** What the button copies, where there is more than one. */
  name?: string;
  children: string;
}) {
  const copy = useCopy(props.children);
  return (
    <div className="codebox">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: long lines have to be scrolled by keyboard too */}
      <pre className="code" tabIndex={0}>
        <code>
          {highlight(props.children, props.language).map((p) =>
            p.tone ? (
              <span key={p.at} className={`t-${p.tone}`}>
                {p.text}
              </span>
            ) : (
              p.text
            ),
          )}
        </code>
      </pre>
      <Button small icon={Copy} label={props.name ? `Copy ${props.name}` : 'Copy'} onClick={copy} />
    </div>
  );
}

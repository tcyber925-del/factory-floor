import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export default function Markdown({ children }: { children: string }) {
  return (
    <div className="text-sm leading-6">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children: linkChildren }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              className="text-[var(--accent)] underline underline-offset-2"
            >
              {linkChildren}
            </a>
          ),
          pre: ({ children: preChildren }) => (
            <pre className="mono my-3 overflow-x-auto rounded-lg bg-[var(--canvas)] p-3 text-xs">
              {preChildren}
            </pre>
          ),
          code: ({ className, children: codeChildren }) => (
            <code className={`mono rounded bg-[var(--canvas)] px-1 py-0.5 text-[12px] ${className ?? ''}`}>
              {codeChildren}
            </code>
          ),
          ul: ({ children: listChildren }) => <ul className="my-2 list-disc pl-5">{listChildren}</ul>,
          ol: ({ children: listChildren }) => <ol className="my-2 list-decimal pl-5">{listChildren}</ol>,
          h1: ({ children: heading }) => <h2 className="mt-4 text-lg font-semibold">{heading}</h2>,
          h2: ({ children: heading }) => <h3 className="mt-4 text-base font-semibold">{heading}</h3>,
          h3: ({ children: heading }) => <h4 className="mt-3 text-sm font-semibold">{heading}</h4>,
          p: ({ children: paragraph }) => <p className="my-2">{paragraph}</p>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

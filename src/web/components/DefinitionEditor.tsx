import { markdown } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import { EditorView } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo } from 'react';

export default function DefinitionEditor({
  path,
  value,
  onChange,
  readOnly,
}: {
  path: string;
  value: string;
  onChange: (value: string) => void;
  readOnly: boolean;
}) {
  // The wrapper drops `aria-label`, so the name has to land on CodeMirror's own
  // contenteditable element, which carries role="textbox".
  const extensions = useMemo(
    () => [
      path.endsWith('.md') ? markdown() : yaml(),
      EditorView.contentAttributes.of({ 'aria-label': `Edit ${path}` }),
    ],
    [path],
  );

  return (
    <CodeMirror
      value={value}
      height="480px"
      theme="light"
      readOnly={readOnly}
      extensions={extensions}
      onChange={onChange}
      basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
    />
  );
}

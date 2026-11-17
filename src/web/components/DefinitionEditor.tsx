import { markdown } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import CodeMirror from '@uiw/react-codemirror';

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
  return (
    <CodeMirror
      value={value}
      height="480px"
      theme="light"
      readOnly={readOnly}
      extensions={[path.endsWith('.md') ? markdown() : yaml()]}
      onChange={onChange}
      basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
      aria-label={`Edit ${path}`}
    />
  );
}

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const mdComponents = { a: (props) => <a {...props} target="_blank" rel="noreferrer noopener" /> };

// GitHub-flavoured Markdown; links open in a new tab.
export const Markdown = ({ children }) => <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={mdComponents}>{children}</ReactMarkdown></div>;

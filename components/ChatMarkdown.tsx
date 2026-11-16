import React from 'react';
import { StyleSheet, Text } from 'react-native';
import Markdown from 'react-native-markdown-display';
import { Colors } from '../constants/Colors';
import { Type } from '../constants/Type';

// Renders an assistant answer. Two safety rules:
//   * if the renderer ever throws on odd input, the answer is shown as plain text —
//     a formatting problem must never blank an answer;
//   * links and remote images are never opened. Answers are built from this property's own data, so
//     a link in one is either a mistake or something injected; tapping it does nothing.

class Boundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function ChatMarkdown({ text }: { text: string }) {
  return (
    <Boundary fallback={<Text style={styles.plain} selectable>{text}</Text>}>
      <Markdown style={mdStyles} onLinkPress={() => false} rules={{
        image: (node) => <Text key={node.key} style={styles.plain}>{node.attributes?.alt || 'Image omitted'}</Text>,
      }}>{text}</Markdown>
    </Boundary>
  );
}

const styles = StyleSheet.create({
  plain: { ...Type.body, color: Colors.label },
});

const mdStyles = StyleSheet.create({
  body: { ...Type.body, color: Colors.label },
  paragraph: { marginTop: 0, marginBottom: 8 },
  strong: { fontWeight: '700' },
  em: { fontStyle: 'italic' },
  heading1: { ...Type.title3, color: Colors.label, marginTop: 4, marginBottom: 6 },
  heading2: { ...Type.headline, color: Colors.label, marginTop: 4, marginBottom: 4 },
  heading3: { ...Type.headline, color: Colors.label, marginTop: 4, marginBottom: 4 },
  bullet_list: { marginBottom: 6 },
  ordered_list: { marginBottom: 6 },
  list_item: { marginBottom: 2 },
  code_inline: { backgroundColor: Colors.fill, borderRadius: 4, paddingHorizontal: 4, color: Colors.label },
  code_block: { backgroundColor: Colors.fill, borderRadius: 8, padding: 8, color: Colors.label, borderWidth: 0 },
  fence: { backgroundColor: Colors.fill, borderRadius: 8, padding: 8, color: Colors.label, borderWidth: 0 },
  hr: { backgroundColor: Colors.separator, height: StyleSheet.hairlineWidth },
  blockquote: { backgroundColor: Colors.fill, borderLeftColor: Colors.tint, borderLeftWidth: 3, paddingHorizontal: 8 },
  link: { color: Colors.label, textDecorationLine: 'none' },
});

import { useEffect, useState } from "react";
import { Share, Text, View } from "react-native";
import { space, type } from "../theme.ts";
import { ActionRow } from "../ui/choice-row.tsx";
import { Group } from "../ui/group.tsx";
import { themedStyles, useStyles } from "../ui/themed.ts";
import { type McpAccess, mcpAccess } from "./mcp-access.ts";

/**
 * Servers that offered MCP during this launch. Only an offer is kept: a server that said no may have
 * been failing for a moment (the Worker answers MCP off with a 503, like an outage), so the next
 * visit asks again.
 */
const known = new Map<string, McpAccess>();

/** Forgets the answers, for tests. */
export function forgetMcpAccess(): void {
  known.clear();
}

function useMcpAccess(server: string): McpAccess | null {
  const [access, setAccess] = useState(() => known.get(server) ?? null);
  useEffect(() => {
    const offered = known.get(server);
    if (offered) {
      setAccess(offered);
      return;
    }
    let live = true;
    mcpAccess(server).then(
      (answer) => {
        if (answer) known.set(server, answer);
        if (live) setAccess(answer);
      },
      () => {
        if (live) setAccess(null);
      },
    );
    return () => {
      live = false;
    };
  }, [server]);
  return access;
}

/**
 * How to connect an AI assistant to the Leve account over MCP. Shown only while the phone syncs
 * with Leve and is signed in (see SyncServerSection), and only once the server confirms it offers
 * MCP, so it never shows a URL that won't work.
 */
export function McpSection({ server }: { server: string }) {
  const styles = useStyles(sheet);
  const access = useMcpAccess(server);
  if (!access) return null;
  const share = () => void Share.share({ message: access.url }).catch(() => {});
  return (
    <Group
      label="AI assistants"
      aside="MCP"
      footnote={
        "Add this URL as a connector in Claude, ChatGPT or another MCP client, then sign in with " +
        "Apple using the Apple ID you use for Leve. Assistants you approve can read your synced " +
        "workouts, progress, routines, notes and measurements" +
        (access.writes ? ", and change them if you allow it." : ". They can't change anything.")
      }
    >
      <View style={styles.url} accessible accessibilityLabel={`Connector URL, ${access.url}`}>
        <Text style={styles.label}>Connector URL</Text>
        <Text selectable style={styles.value}>
          {access.url}
        </Text>
      </View>
      <ActionRow
        label="Copy or share URL"
        divider
        accessibilityHint="Opens the share sheet, where you can copy it"
        onPress={share}
      />
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  url: { paddingVertical: space.md, paddingHorizontal: space.lg },
  label: { ...type.rowTitle, color: c.fg },
  value: { ...type.value, color: c.fg2, marginTop: space.xs },
}));

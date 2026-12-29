import Ionicons from "@expo/vector-icons/Ionicons";
import { type ComponentProps, useMemo } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  formatStatementDate,
  inrCurrency,
  labelize,
  percentage,
} from "../src/format";
import { PageHeader, StatePanel } from "../src/mobile-ui";
import { type Theme, useTheme } from "../src/theme";
import { api } from "@investment-sync/backend/api";
import { useQuery } from "convex/react";

export default function HoldingsScreen() {
  const positions = useQuery(api.portfolio.positions);
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const data = positions?.current ?? [];

  return (
    <SafeAreaView edges={["left", "right"]} style={styles.screen}>
      <FlatList
        contentContainerStyle={styles.content}
        data={data}
        keyExtractor={(item) => item.id}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <PageHeader
            description="Latest committed positions. Updates automatically."
            eyebrow="Current positions"
            title="Holdings"
          />
        }
        ListEmptyComponent={
          positions === undefined ? (
            <LoadingList styles={styles} />
          ) : (
            <StatePanel
              description="Import portfolio data from the web app first."
              title="No committed holdings"
            />
          )
        }
        renderItem={({ index, item }) => {
          const pnl = item.pnlAmountInInr ?? 0;
          const indicator: ComponentProps<typeof Ionicons> =
            pnl > 0
              ? { color: theme.positive, name: "arrow-up" }
              : pnl < 0
                ? { color: theme.negative, name: "arrow-down" }
                : { color: theme.mutedForeground, name: "remove" };
          const name = item.symbol ?? item.instrumentName;
          const formattedReturn =
            item.pnlPercent === null
              ? "Unavailable"
              : `${percentage.format(Number(item.pnlPercent))}%`;

          return (
            <View
              accessible
              accessibilityLabel={`${name}, ${inrCurrency.format(
                item.currentValueInInr,
              )}, return ${formattedReturn}`}
              style={[
                styles.holdingRow,
                index === 0 && styles.firstHoldingRow,
                index === data.length - 1 && styles.lastHoldingRow,
              ]}
            >
              <View style={styles.holdingHeader}>
                <Text numberOfLines={1} style={styles.symbol}>
                  {name}
                </Text>
                <Text
                  adjustsFontSizeToFit
                  numberOfLines={1}
                  style={styles.value}
                >
                  {inrCurrency.format(item.currentValueInInr)}
                </Text>
              </View>
              <Text numberOfLines={1} style={styles.meta}>
                {item.accountName} · {labelize(item.assetClass)}
              </Text>
              <View style={styles.holdingFooter}>
                <Text style={styles.date}>
                  As of {formatStatementDate(item.snapshotDate)}
                </Text>
                <View style={styles.returnBlock}>
                  <Ionicons {...indicator} size={13} />
                  <Text
                    style={[styles.returnValue, { color: indicator.color }]}
                  >
                    {formattedReturn}
                  </Text>
                </View>
              </View>
            </View>
          );
        }}
      />
    </SafeAreaView>
  );
}

function LoadingList({ styles }: { styles: ReturnType<typeof createStyles> }) {
  return (
    <View
      accessibilityLabel="Loading holdings"
      accessibilityRole="progressbar"
      style={styles.loadingList}
    >
      {[0, 1, 2].map((item) => (
        <View key={item} style={styles.loadingRow}>
          <View style={[styles.loadingBar, styles.loadingName]} />
          <View style={[styles.loadingBar, styles.loadingMeta]} />
          <View style={[styles.loadingBar, styles.loadingValue]} />
        </View>
      ))}
    </View>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    screen: { backgroundColor: theme.background, flex: 1 },
    content: { padding: 18, paddingBottom: 28 },
    holdingRow: {
      backgroundColor: theme.surface,
      borderBottomColor: theme.border,
      borderBottomWidth: 1,
      borderLeftColor: theme.border,
      borderLeftWidth: 1,
      borderRightColor: theme.border,
      borderRightWidth: 1,
      minHeight: 108,
      padding: 16,
    },
    firstHoldingRow: {
      borderTopColor: theme.border,
      borderTopLeftRadius: 12,
      borderTopRightRadius: 12,
      borderTopWidth: 1,
    },
    lastHoldingRow: {
      borderBottomLeftRadius: 12,
      borderBottomRightRadius: 12,
    },
    holdingHeader: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 14,
      justifyContent: "space-between",
    },
    symbol: {
      color: theme.foreground,
      flex: 1,
      fontSize: 16,
      fontWeight: "700",
      minWidth: 0,
    },
    value: {
      color: theme.foreground,
      flexShrink: 1,
      fontSize: 15,
      fontVariant: ["tabular-nums"],
      fontWeight: "700",
      textAlign: "right",
    },
    meta: {
      color: theme.mutedForeground,
      fontSize: 13,
      lineHeight: 19,
      marginTop: 4,
    },
    holdingFooter: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      marginTop: 15,
    },
    date: { color: theme.mutedForeground, fontSize: 12 },
    returnBlock: { alignItems: "center", flexDirection: "row", gap: 3 },
    returnValue: {
      fontSize: 13,
      fontVariant: ["tabular-nums"],
      fontWeight: "700",
    },
    loadingList: {
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderRadius: 12,
      borderWidth: 1,
      overflow: "hidden",
    },
    loadingRow: {
      borderBottomColor: theme.border,
      borderBottomWidth: 1,
      height: 108,
      padding: 16,
    },
    loadingBar: { backgroundColor: theme.skeleton, borderRadius: 5 },
    loadingName: { height: 15, width: "44%" },
    loadingMeta: { height: 11, marginTop: 8, width: "66%" },
    loadingValue: { height: 13, marginTop: 20, width: "32%" },
  });
}

import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text } from 'react-native';
import type { HistoryPerson } from '../lib/api';
import { colors, radius, shadow, space } from '../lib/theme';

// "All users" button of the History screen. It opens a list of everyone who has
// receipts, with how many. Staff only.

interface Props {
  people: HistoryPerson[];
  loading: boolean;
  /** The chosen person's key, or null for everyone. */
  value: string | null;
  onChange: (key: string | null) => void;
}

export function PersonPicker({ people, loading, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const label = value === null ? 'All users' : (people.find((p) => p.key === value)?.name ?? 'Selected user');
  const choices: HistoryPerson[] = [{ key: '', name: 'All users', receipts: people.reduce((sum, p) => sum + p.receipts, 0) }, ...people];

  const choose = (key: string) => {
    setOpen(false);
    onChange(key || null);
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Filter by user: ${label}`}
        onPress={() => setOpen(true)}
        style={[styles.button, value !== null && styles.buttonActive]}
      >
        <Ionicons name="person" size={14} color={value !== null ? colors.primaryText : colors.muted} />
        <Text style={[styles.buttonText, value !== null && { color: colors.primaryText }]} numberOfLines={1}>
          {label}
        </Text>
        <Ionicons name="chevron-down" size={14} color={value !== null ? colors.primaryText : colors.muted} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" statusBarTranslucent onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close the list">
          {/* Presses inside the panel must not close it. */}
          <Pressable style={styles.panel} onPress={() => undefined}>
            <Text style={styles.title}>Show receipts of</Text>
            {loading ? (
              <ActivityIndicator color={colors.primary} style={styles.loading} />
            ) : (
              <FlatList
                data={choices}
                keyExtractor={(p) => p.key}
                renderItem={({ item }) => {
                  const selected = (value ?? '') === item.key;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Show ${item.name}`}
                      accessibilityState={{ selected }}
                      onPress={() => choose(item.key)}
                      style={({ pressed }) => [styles.row, selected && styles.rowSelected, pressed && { opacity: 0.6 }]}
                    >
                      <Text style={[styles.name, selected && { fontWeight: '800' }]} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.count}>{item.receipts}</Text>
                      {selected && <Ionicons name="checkmark" size={18} color={colors.accent} />}
                    </Pressable>
                  );
                }}
              />
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 42,
    maxWidth: 150,
    paddingHorizontal: space.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  buttonActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  buttonText: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: colors.text },
  backdrop: { flex: 1, backgroundColor: colors.overlay, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  panel: { width: '100%', maxWidth: 380, maxHeight: '75%', backgroundColor: colors.card, borderRadius: radius + 4, paddingVertical: space.lg, ...shadow },
  title: { fontSize: 18, fontWeight: '800', color: colors.text, paddingHorizontal: space.lg, marginBottom: space.sm },
  loading: { paddingVertical: space.xl },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 46, paddingHorizontal: space.lg },
  rowSelected: { backgroundColor: colors.accentBg },
  name: { flex: 1, fontSize: 16, color: colors.text },
  count: { fontSize: 14, color: colors.muted },
});

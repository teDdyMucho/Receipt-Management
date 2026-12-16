import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { colors, space } from '../lib/theme';

// The search bar of the History screen, with a button that clears it.
export function SearchBox({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.box, focused && { borderColor: colors.primary }]}>
      <Ionicons name="search" size={17} color={colors.muted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder="Search receipts..."
        placeholderTextColor={colors.faint}
        accessibilityLabel="Search receipts"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        maxLength={80}
        style={styles.input}
      />
      {value !== '' && (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear the search" onPress={() => onChange('')} hitSlop={8}>
          <Ionicons name="close-circle" size={18} color={colors.faint} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 42,
    paddingHorizontal: space.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  // The whole bar shows the focus, so the browser's own outline is off. 16 or more keeps an iPhone browser from zooming in when the box is tapped.
  input: { flex: 1, minWidth: 0, minHeight: 40, fontSize: 16, color: colors.text, outlineWidth: 0 },
});

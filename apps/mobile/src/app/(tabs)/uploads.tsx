import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { PersonPicker } from '../../components/PersonPicker';
import { ReceiptCard } from '../../components/ReceiptCard';
import { RemoteReceiptCard } from '../../components/RemoteReceiptCard';
import { SearchBox } from '../../components/SearchBox';
import { TypeFilter, matchesType, type TypeChoice } from '../../components/TypeFilter';
import { Button, EmptyState, OfflineBanner, SectionTitle } from '../../components/ui';
import { errorText, listHistory, listHistoryPeople, type HistoryPerson, type RemoteReceipt } from '../../lib/api';
import { resetForRetry } from '../../lib/db';
import { showMessage } from '../../lib/dialog';
import { useSession } from '../../lib/session';
import { uploadState } from '../../lib/status';
import { syncNow, syncReceipt } from '../../lib/sync';
import { colors, radius, shadow, space, type } from '../../lib/theme';

// History (spec 8.5, "Uploads"). Receipts live in the office database, so this
// list comes from the server: a link name sees its own, staff see everyone's.
// A receipt is only on the phone while it has not uploaded yet (or failed); those
// are shown first, with Try again.
export default function Uploads() {
  const { identity, receipts, online, refresh } = useSession();
  const [syncing, setSyncing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [typeFilter, setTypeFilter] = useState<TypeChoice>('all');
  const [person, setPerson] = useState<string | null>(null);
  // What is in the search bar, and what the list was last searched for.
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<HistoryPerson[] | null>(null);
  const [remote, setRemote] = useState<RemoteReceipt[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** How many receipts match the filters. */
  const [matching, setMatching] = useState(0);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // True until the first answer from the server, so an empty list is not called empty too early.
  const [loading, setLoading] = useState(true);
  // Goes up with every fresh load, so a slow answer cannot land in a newer list.
  const loadId = useRef(0);

  const name = identity?.name ?? null;
  const isStaff = identity?.kind === 'staff';
  const loadRemote = useCallback(async () => {
    if (!name) return;
    const id = ++loadId.current;
    try {
      const page = await listHistory({ type: typeFilter, search, person });
      if (id !== loadId.current) return;
      setRemote(page.receipts);
      setMatching(page.total ?? page.receipts.length);
      setNext(page.next);
      setLoadError(null);
    } catch (e) {
      if (id === loadId.current) setLoadError(errorText(e));
    } finally {
      if (id === loadId.current) setLoading(false);
    }
  }, [name, typeFilter, search, person]);

  /** Changes a filter; the new list is read by the effect below. */
  const show = (change: { type?: TypeChoice; person?: string | null; search?: string }) => {
    const to = { type: typeFilter, person, search, ...change };
    if (to.type === typeFilter && to.person === person && to.search === search) return;
    loadId.current += 1;
    setRemote([]);
    setNext(null);
    setLoadError(null);
    setLoading(true);
    setTypeFilter(to.type);
    setPerson(to.person);
    setSearch(to.search);
  };

  const loadMore = async () => {
    if (!next || loadingMore) return;
    const id = loadId.current;
    setLoadingMore(true);
    try {
      const page = await listHistory({ type: typeFilter, search, person }, next);
      if (id !== loadId.current) return;
      // A receipt uploaded in the meantime shifts the pages, so the same one can come twice.
      setRemote((list) => {
        const have = new Set(list.map((r) => r.id));
        return [...list, ...page.receipts.filter((r) => !have.has(r.id))];
      });
      setNext(page.next);
    } catch (e) {
      if (id === loadId.current) showMessage('Could not load more', errorText(e));
    } finally {
      setLoadingMore(false);
    }
  };

  // Read when the screen opens, when a filter changes, and when a receipt
  // leaves the phone (it was uploaded, so it is on the server now).
  const onPhone = receipts.length;
  useFocusEffect(
    useCallback(() => {
      void onPhone;
      void loadRemote();
    }, [loadRemote, onPhone]),
  );

  // Search once the person stops typing.
  useEffect(() => {
    const wanted = searchText.trim();
    if (wanted === search) return;
    const timer = setTimeout(() => show({ search: wanted }), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show is new on every render; every filter it reads is listed
  }, [searchText, search, typeFilter, person]);

  // The names for the user filter.
  useFocusEffect(
    useCallback(() => {
      if (!isStaff) return;
      let left = false;
      listHistoryPeople()
        .then((data) => {
          if (!left) setPeople(data.people);
        })
        .catch(() => undefined); // the list itself reports connection problems
      return () => {
        left = true;
      };
    }, [isStaff]),
  );

  const failed = receipts.filter((r) => uploadState(r) === 'failed').length;
  const notSent = receipts.length - failed;
  const filtering = typeFilter !== 'all' || person !== null || search !== '';
  // Receipts still on this phone are the signed-in person's own.
  const waitingHere = useMemo(() => {
    if (person !== null && person.toLowerCase() !== (name ?? '').toLowerCase()) return [];
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return receipts.filter((r) => {
      const d = r.details;
      const text = [d.total, d.work_order, d.tenant_address, d.type_other, r.identity].join(' ').toLowerCase();
      return matchesType(d.type, typeFilter) && words.every((w) => text.includes(w.replace(/^\$/, '')));
    });
  }, [receipts, typeFilter, person, search, name]);
  const uploaded = useMemo(() => {
    const here = new Set(receipts.map((r) => r.client_uuid));
    return remote.filter((r) => !r.client_uuid || !here.has(r.client_uuid));
  }, [remote, receipts]);

  const onSyncNow = async () => {
    setSyncing(true);
    const result = await syncNow(identity?.name);
    setSyncing(false);
    showMessage('Sync', result.message);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refresh(), loadRemote()]);
    setRefreshing(false);
  };

  return (
    <View style={styles.screen}>
      {/* The counts and the Type filter stay in place while the list scrolls under them. */}
      <View style={styles.fixed}>
        <View style={styles.searchRow}>
          <SearchBox value={searchText} onChange={setSearchText} />
          {isStaff && (
            <PersonPicker
              people={people ?? []}
              loading={people === null}
              value={person}
              onChange={(key) => show({ person: key })}
            />
          )}
        </View>
        <View style={styles.stats}>
          <Stat value={loading ? '…' : matching} label={filtering ? 'Found' : 'Success'} color={colors.synced} />
          <Stat value={failed} label="Failed" color={colors.failed} />
        </View>
        <TypeFilter value={typeFilter} onChange={(nextType) => show({ type: nextType })} />
      </View>
      <FlatList
        data={uploaded}
        keyExtractor={(r) => r.id}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
        ListHeaderComponent={
          <View style={styles.header}>
            {!online && <OfflineBanner />}
            {(failed > 0 || notSent > 0) && (
              <View style={styles.summaryRow}>
                <Text style={styles.summary}>
                  {failed > 0
                    ? 'Failed receipts are not in the office database. Tap Sync now to try again.'
                    : `${notSent} receipt${notSent === 1 ? ' is' : 's are'} not uploaded yet. Finish the details to upload.`}
                </Text>
                <Button label="Sync now" icon="sync" size="small" variant="secondary" busy={syncing} onPress={() => void onSyncNow()} />
              </View>
            )}
            {!!loadError && (
              <Text style={styles.error} accessibilityRole="alert">
                {loadError}
              </Text>
            )}

            {!!loadError && <Button label="Try again" icon="refresh" size="small" variant="secondary" busy={refreshing} onPress={() => void onRefresh()} />}

            {waitingHere.length > 0 && (
              <View style={styles.section}>
                <SectionTitle>Not uploaded yet</SectionTitle>
                {waitingHere.map((item) => (
                  <ReceiptCard
                    key={item.client_uuid}
                    receipt={item}
                    onOpen={() => router.push({ pathname: '/receipt/[id]', params: { id: item.client_uuid } })}
                    onAddDetails={() => router.push({ pathname: '/wizard/[id]', params: { id: item.client_uuid } })}
                    onRetry={() => void resetForRetry(item.client_uuid).then(() => syncReceipt(item.client_uuid))}
                  />
                ))}
              </View>
            )}
            {uploaded.length > 0 && <SectionTitle>{isStaff ? "Everyone's receipts" : 'Uploaded receipts'}</SectionTitle>}
          </View>
        }
        ListEmptyComponent={
          loading ? (
            <View style={styles.loading}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={styles.statLabel}>Loading receipts...</Text>
            </View>
          ) : waitingHere.length > 0 || loadError ? undefined : !filtering && receipts.length === 0 ? (
            <EmptyState icon="receipt-outline" title="No receipts yet" text="Use Scan to add your first one." />
          ) : (
            <EmptyState icon="funnel-outline" title="Nothing here" text="No receipts match your search and filters." />
          )
        }
        renderItem={({ item }) => (
          <RemoteReceiptCard
            receipt={item}
            showPerson={isStaff}
            canEdit={isStaff}
            // A link name can delete its own receipts; staff can delete any.
            canDelete
            onChanged={() => void loadRemote()}
          />
        )}
        ItemSeparatorComponent={() => <View style={{ height: space.md }} />}
        ListFooterComponent={
          next ? (
            <View style={styles.more}>
              <Text style={styles.summary}>
                Showing the newest {remote.length} of {matching}
              </Text>
              <Button label="Load more" icon="chevron-down" size="small" variant="secondary" busy={loadingMore} onPress={() => void loadMore()} />
            </View>
          ) : undefined
        }
      />
    </View>
  );
}

function Stat({ value, label, color }: { value: number | string; label: string; color: string }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, { color }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  fixed: {
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    backgroundColor: colors.bg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  content: { padding: space.lg, flexGrow: 1 },
  header: { gap: space.md, marginBottom: space.md },
  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  summary: { flex: 1, ...type.small },
  stats: { flexDirection: 'row', gap: space.sm },
  stat: { flex: 1, backgroundColor: colors.card, borderRadius: radius, paddingVertical: space.sm, alignItems: 'center', ...shadow },
  statValue: { fontSize: 22, fontWeight: '800' },
  statLabel: { fontSize: 12, color: colors.muted, fontWeight: '600', marginTop: 2 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  loading: { alignItems: 'center', gap: space.md, paddingVertical: space.xxl * 1.5 },
  more: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.lg },
  section: { gap: space.md, marginBottom: space.sm },
  error: { color: colors.danger, fontSize: 14 },
});

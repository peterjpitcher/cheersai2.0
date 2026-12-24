'use client';

/**
 * Editor data hook for the link-in-bio page.
 * Wraps React Query for profile + tiles fetching and provides mutation wrappers
 * for upsert, tile CRUD, and reorder operations.
 */

import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  getProfileWithTiles,
  saveProfile,
  saveTile,
  deleteTile,
  reorderTiles as reorderTilesAction,
} from '@/app/actions/link-in-bio';
import type {
  LinkInBioProfile,
  LinkInBioTile,
  UpdateLinkInBioProfileInput,
  UpsertLinkInBioTileInput,
} from '@/lib/link-in-bio/types';

const QUERY_KEY = ['link-in-bio', 'editor'] as const;

interface UseLinkInBioEditorReturn {
  profile: LinkInBioProfile | null;
  tiles: LinkInBioTile[];
  isLoading: boolean;
  /** True only once the saved page has been read. Nothing may be edited or saved before that. */
  hasData: boolean;
  retry: () => void;
  updateProfile: (input: UpdateLinkInBioProfileInput) => Promise<void>;
  addTile: (input: UpsertLinkInBioTileInput) => Promise<void>;
  updateTile: (tileId: string, input: UpsertLinkInBioTileInput) => Promise<void>;
  removeTile: (tileId: string) => Promise<void>;
  reorderTiles: (tileIdsInOrder: string[]) => Promise<void>;
}

export function useLinkInBioEditor(): UseLinkInBioEditorReturn {
  const queryClient = useQueryClient();

  const { data, isFetching, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const result = await getProfileWithTiles();
      if (!result.data) throw new Error(result.error);
      return result.data;
    },
    // The owner is offered "Try again" straight away.
    retry: false,
  });

  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  }, [queryClient]);

  const profileMutation = useMutation({
    mutationFn: (input: UpdateLinkInBioProfileInput) => saveProfile(input),
    onSuccess: invalidate,
  });

  const addTileMutation = useMutation({
    mutationFn: (input: UpsertLinkInBioTileInput) => saveTile(input),
    onSuccess: invalidate,
  });

  const updateTileMutation = useMutation({
    mutationFn: ({ tileId, input }: { tileId: string; input: UpsertLinkInBioTileInput }) =>
      saveTile({ ...input, id: tileId }),
    onSuccess: invalidate,
  });

  const removeTileMutation = useMutation({
    mutationFn: (tileId: string) => deleteTile(tileId),
    onSuccess: invalidate,
  });

  const reorderMutation = useMutation({
    mutationFn: (tileIdsInOrder: string[]) =>
      reorderTilesAction(tileIdsInOrder),
    onSuccess: invalidate,
  });

  const updateProfile = useCallback(
    async (input: UpdateLinkInBioProfileInput) => {
      await profileMutation.mutateAsync(input);
    },
    [profileMutation],
  );

  const addTile = useCallback(
    async (input: UpsertLinkInBioTileInput) => {
      await addTileMutation.mutateAsync(input);
    },
    [addTileMutation],
  );

  const updateTile = useCallback(
    async (tileId: string, input: UpsertLinkInBioTileInput) => {
      await updateTileMutation.mutateAsync({ tileId, input });
    },
    [updateTileMutation],
  );

  const removeTile = useCallback(
    async (tileId: string) => {
      await removeTileMutation.mutateAsync(tileId);
    },
    [removeTileMutation],
  );

  const reorderTiles = useCallback(
    async (tileIdsInOrder: string[]) => {
      await reorderMutation.mutateAsync(tileIdsInOrder);
    },
    [reorderMutation],
  );

  return {
    profile: data?.profile ?? null,
    tiles: data?.tiles ?? [],
    isLoading: !data && isFetching,
    hasData: data !== undefined,
    retry,
    updateProfile,
    addTile,
    updateTile,
    removeTile,
    reorderTiles,
  };
}

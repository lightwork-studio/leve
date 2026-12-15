import { type ReactNode, type Ref, useEffect, useImperativeHandle, useRef } from "react";
import { FlatList, View } from "react-native";
import { outOfReach } from "./focus.ts";

/** How long a scroll to a page may pause before it counts as over. */
const SETTLED = 150;

export interface PagesHandle {
  /** Slides to a page, or jumps there. */
  goTo: (index: number, animated: boolean) => void;
}

/**
 * Pages of one width, side by side, browsed by swiping or with `goTo`. The page shown changes as it
 * passes the middle of a swipe, and at once on the way to a page asked for.
 */
export function Pages<T extends { key: string }>({
  ref,
  pages,
  width,
  current,
  onShow,
  onMove,
  windowSize,
  renderPage,
  extraData,
}: {
  ref?: Ref<PagesHandle>;
  pages: T[];
  width: number;
  current: number;
  onShow: (index: number) => void;
  /** The pages were dragged, or are sliding to the one asked for: where things are on them changes. */
  onMove?: () => void;
  /** How many pages to keep drawn (see FlatList), for pages with a lot on them. */
  windowSize?: number;
  renderPage: (index: number) => ReactNode;
  extraData?: unknown;
}) {
  const list = useRef<FlatList<T>>(null);
  // The page being scrolled to: the ones passed on the way there aren't shown.
  const heading = useRef<number | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Laid out afresh when the width or the pages change, opening on the same page: one arriving in
  // front of it would otherwise shift the page on screen.
  const layout = `${width}:${pages.map((page) => page.key).join()}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list isn't heading anywhere.
  useEffect(() => {
    heading.current = null;
    return () => clearTimeout(settle.current);
  }, [layout]);
  useImperativeHandle(
    ref,
    () => ({
      goTo: (index, animated) => {
        if (index < 0 || index >= pages.length || !list.current) return;
        heading.current = index;
        list.current.scrollToOffset({ offset: index * width, animated });
        onShow(index);
      },
    }),
    [pages.length, width, onShow],
  );
  const at = (x: number) => Math.min(pages.length - 1, Math.max(0, Math.round(x / width)));
  return (
    <FlatList
      key={layout}
      ref={list}
      initialScrollIndex={current}
      onScrollBeginDrag={() => {
        heading.current = null;
        onMove?.();
      }}
      onScroll={({ nativeEvent }) => {
        const { x } = nativeEvent.contentOffset;
        clearTimeout(settle.current);
        if (heading.current === null) return onShow(at(x));
        onMove?.();
        if (Math.abs(x - heading.current * width) <= 1) {
          heading.current = null;
          return;
        }
        // Stopped short of the page, say by a scroll wheel: show where it stopped instead.
        settle.current = setTimeout(() => {
          heading.current = null;
          onShow(at(x));
        }, SETTLED);
      }}
      scrollEventThrottle={32}
      horizontal
      pagingEnabled
      showsHorizontalScrollIndicator={false}
      data={pages}
      extraData={extraData}
      initialNumToRender={2}
      {...(windowSize ? { windowSize, maxToRenderPerBatch: 1 } : {})}
      keyExtractor={(page) => page.key}
      getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
      renderItem={({ index }) => (
        <View style={{ width }} {...outOfReach(index !== current)}>
          {renderPage(index)}
        </View>
      )}
    />
  );
}

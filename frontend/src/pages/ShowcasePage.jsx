import { usePublicBrowseState } from '../hooks/usePublicHistory.js'
import { RatingPreferencesContext } from '../components/PersonalScore.jsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import { useLocation, useNavigate } from 'react-router-dom'
import api from '../api/api.js'
import AnimeGrid from '../components/AnimeGrid.jsx'
import AnimeList from '../components/AnimeList.jsx'
import BackToTop from '../components/BackToTop.jsx'
import DetailModal from '../components/DetailModal.jsx'
import FilterBar from '../components/FilterBar.jsx'
import Header from '../components/Header.jsx'
import {
  PageNavigation,
  PageSizeSelector,
  PriorityNotice,
} from '../components/RecordPaginationControls.jsx'
import StatsSummary from '../components/StatsSummary.jsx'
import { matchesCustomQuickFilter as matchesShowcaseQuickFilter } from '../utils/quickFilter.js'
import { loadCompleteQuickFilters } from '../utils/quickFilterOrder.js'
import { comparePeriod } from '../utils/animeDisplay.js'
import { mapRecordToAnimeItem } from '../utils/recordMapping.js'

gsap.registerPlugin(useGSAP)

let hasPlayedPublicEntrance = false


function ShowcasePage() {
  const publicPageRef = useRef(null)
  const skipInitialEntrance = useRef(
    hasPlayedPublicEntrance
    || (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ).current
  const shouldAnimateInitialEntrance = useRef(!skipInitialEntrance)
  const [isContentReady, setIsContentReady] = useState(skipInitialEntrance)
  const [isControlsEntranceComplete, setIsControlsEntranceComplete] = useState(skipInitialEntrance)
  const [isRecordsReady, setIsRecordsReady] = useState(skipInitialEntrance)
  const navigate = useNavigate()
  const location = useLocation()
  const initialParams = new URLSearchParams(location.search)
  const curatedRecordIds = initialParams.get('record_ids') || ''
  const [db, setDb] = useState([])
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [detailError, setDetailError] = useState('')
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [selectedItem, setSelectedItem] = useState(null)
  const [searchQuery, setSearchQuery] = usePublicBrowseState('searchQuery', () => (initialParams.get('search') || '').slice(0, 120))
  const [tagFilter, setTagFilter] = usePublicBrowseState('tagFilter', 'all')
  const [yearFilter, setYearFilter] = usePublicBrowseState('yearFilter', 'all')
  const [statusFilter, setStatusFilter] = usePublicBrowseState('statusFilter', 'all')
  const [sortOrder, setSortOrder] = usePublicBrowseState('sortOrder', 'date-desc')
  const [typeFilter, setTypeFilter] = usePublicBrowseState('typeFilter', 'all')
  const [view, setView] = usePublicBrowseState('view', 'list')
  const [showcaseQuickFilters, setShowcaseQuickFilters] = useState([])
  const [activeCustomFilterId, setActiveCustomFilterId] = usePublicBrowseState('activeCustomFilterId', () => /^\d+$/.test(initialParams.get('quick_filter') || '') ? Number(initialParams.get('quick_filter')) : null)
  const [currentPage, setCurrentPage] = usePublicBrowseState('currentPage', 1)
  const [pageSize, setPageSize] = usePublicBrowseState('pageSize', () => ['12', '24', '48', '96'].includes(initialParams.get('page_size')) ? initialParams.get('page_size') : initialParams.size ? '24' : 'all')
  const [showcaseTotal, setShowcaseTotal] = useState(null)
  const [hasNextPage, setHasNextPage] = useState(false)
  const [hasPreviousPage, setHasPreviousPage] = useState(false)
  const [isShowcaseLoading, setIsShowcaseLoading] = useState(false)
  const [statsData, setStatsData] = useState(null)
  const [filterOptions, setFilterOptions] = useState({ tags: [], years: [] })
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(() => searchQuery.trim())
  const [lastLoadedPage, setLastLoadedPage] = useState(0)
  const shouldScrollAfterPageChange = useRef(false)
  const paginatedFilterKey = pageSize === 'all'
    ? 'all'
    : JSON.stringify([
        debouncedSearchQuery, tagFilter, yearFilter, statusFilter,
        sortOrder, typeFilter, activeCustomFilterId,
        curatedRecordIds,
      ])

  useEffect(() => {
    if (window.innerWidth < 768) setView('grid')
  }, [])

  const syncedPublicSearch = useRef(location.search)
  useEffect(() => {
    if (syncedPublicSearch.current === location.search) return
    syncedPublicSearch.current = location.search
    const params = new URLSearchParams(location.search)
    const search = (params.get('search') || '').slice(0, 120)
    setSearchQuery(search)
    setDebouncedSearchQuery(search.trim())
    setActiveCustomFilterId(/^\d+$/.test(params.get('quick_filter') || '') ? Number(params.get('quick_filter')) : null)
    if (params.has('search') || params.has('quick_filter')) setPageSize('24')
  }, [location.search])

  useEffect(() => {
    const id = new URLSearchParams(location.search).get('record')
    setDetailError('')
    setSelectedItem(null)
    setIsModalOpen(false)
    if (!id) return undefined
    if (!/^[1-9]\d{0,9}$/.test(id)) { setDetailError('这份公开记录链接不完整，请从列表重新选择。'); return undefined }
    const controller = new AbortController()
    api.get(`showcase/${id}/`, { signal: controller.signal, optionalAuth: true }).then(response => {
      if (!controller.signal.aborted) { setSelectedItem(mapRecordToAnimeItem(response.data)); setIsModalOpen(true) }
    }).catch(() => { if (!controller.signal.aborted) setDetailError('这份记录暂时无法读取，可能已调整公开状态。你仍可浏览其他公开记录。') })
    return () => controller.abort()
  }, [location.search])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearchQuery(searchQuery.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [searchQuery])

  const previousFilterKey = useRef(paginatedFilterKey)
  useEffect(() => {
    if (pageSize !== 'all' && previousFilterKey.current !== paginatedFilterKey) setCurrentPage(1)
    previousFilterKey.current = paginatedFilterKey
  }, [activeCustomFilterId, debouncedSearchQuery, pageSize, sortOrder, statusFilter, tagFilter, typeFilter, yearFilter])

  useEffect(() => {
    let isMounted = true

    const controller = new AbortController()

    const loadPublicShowcase = async () => {
      setIsShowcaseLoading(true)
      setLoadError('')
      const requestParams = {
        page: currentPage,
        page_size: pageSize,
        record_ids: curatedRecordIds || undefined,
      }
      if (pageSize !== 'all') {
        Object.assign(requestParams, {
          search: debouncedSearchQuery || undefined,
          tag: tagFilter !== 'all' ? tagFilter : undefined,
          year: yearFilter !== 'all' ? yearFilter : undefined,
          status: statusFilter !== 'all' ? statusFilter : undefined,
          sort: sortOrder,
          type_filter: typeFilter !== 'all' ? typeFilter : undefined,
          quick_filter: activeCustomFilterId ?? undefined,
        })
      }
      const [showcaseResult] = await Promise.allSettled([
        api.get('showcase/', { params: requestParams, signal: controller.signal }),
      ])

      if (!isMounted) return
      if (showcaseResult.status === 'fulfilled') {
        const payload = showcaseResult.value.data
        const data = Array.isArray(payload) ? payload : payload.results ?? []
        setDb(data.map(mapRecordToAnimeItem))
        setShowcaseTotal(Array.isArray(payload) ? data.length : payload.count)
        setHasNextPage(!Array.isArray(payload) && Boolean(payload.next))
        setHasPreviousPage(!Array.isArray(payload) && Boolean(payload.previous))
        setLastLoadedPage(currentPage)
      } else {
        setDb([])
        setShowcaseTotal(null)
        setLoadError('公开记录暂时未能读取，请重试。')
      }
      setIsShowcaseLoading(false)
    }

    loadPublicShowcase()
    return () => {
      isMounted = false
      controller.abort()
    }
  }, [currentPage, pageSize, paginatedFilterKey, loadAttempt, curatedRecordIds])

  // Shared metadata is stable across pagination/filter changes. Refresh it
  // when entering the page, rather than repeating all three reads per page.
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    Promise.allSettled([
      loadCompleteQuickFilters(api, 'showcase-filters/', controller.signal),
      api.get('showcase/stats/', { signal: controller.signal }),
      api.get('showcase/filter-options/', { signal: controller.signal }),
    ]).then(([filtersResult, statsResult, optionsResult]) => {
      if (!active) return
      if (filtersResult.status === 'fulfilled') {
        const filters = Array.isArray(filtersResult.value.data)
          ? filtersResult.value.data
          : filtersResult.value.data.results ?? []
        setShowcaseQuickFilters(filters)
        setActiveCustomFilterId((current) => (
          current === null || filters.some((filter) => filter.id === current)
            ? current
            : null
        ))
      }
      if (statsResult.status === 'fulfilled') {
        setStatsData(statsResult.value.data)
      }
      if (optionsResult.status === 'fulfilled') {
        setFilterOptions(optionsResult.value.data)
      }
    })
    return () => { active = false; controller.abort() }
  }, [])

  useEffect(() => {
    if (lastLoadedPage !== currentPage || !shouldScrollAfterPageChange.current) return undefined
    const frame = window.requestAnimationFrame(() => {
      document.querySelector('#showcasePaginationTop')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
      shouldScrollAfterPageChange.current = false
    })
    return () => window.cancelAnimationFrame(frame)
  }, [currentPage, lastLoadedPage])

  useEffect(() => {
    if (!isControlsEntranceComplete || isShowcaseLoading || isRecordsReady) return undefined
    const frame = window.requestAnimationFrame(() => setIsRecordsReady(true))
    return () => window.cancelAnimationFrame(frame)
  }, [isControlsEntranceComplete, isRecordsReady, isShowcaseLoading])

  const activeShowcaseFilter = useMemo(
    () => showcaseQuickFilters.find((filter) => filter.id === activeCustomFilterId) ?? null,
    [activeCustomFilterId, showcaseQuickFilters],
  )

  const filteredAnime = useMemo(() => {
    if (pageSize !== 'all') return db

    const searchValue = searchQuery.toLowerCase().trim()
    const filtered = db.filter((item) => {
      const matchChinese = item.title.toLowerCase().includes(searchValue)
      const matchJapanese = item.japaneseTitle
        ? item.japaneseTitle.toLowerCase().includes(searchValue)
        : false
      const matchSearch = matchChinese || matchJapanese
      const matchTag = tagFilter === 'all' || item.tags.includes(tagFilter)
      const matchYear = yearFilter === 'all' || item.period.startsWith(yearFilter)
      const matchStatus = statusFilter === 'all' || item.status === statusFilter

      const matchQuick = matchesShowcaseQuickFilter(item, activeShowcaseFilter)

      return matchSearch && matchTag && matchYear && matchStatus && matchQuick
    })

    return filtered.sort((a, b) => {
      const isAPending =
        a.score === null || a.period.includes('待定') || a.period === '未定档'
      const isBPending =
        b.score === null || b.period.includes('待定') || b.period === '未定档'

      if (isAPending && !isBPending) return 1
      if (!isAPending && isBPending) return -1
      if (isAPending && isBPending) return comparePeriod(a.period, b.period)

      switch (sortOrder) {
        case 'date-desc':
          return comparePeriod(b.period, a.period)
        case 'date-asc':
          return comparePeriod(a.period, b.period)
        case 'score-desc':
          return b.score - a.score
        case 'score-asc':
          return a.score - b.score
        default:
          return 0
      }
    })
  }, [activeShowcaseFilter, db, pageSize, searchQuery, sortOrder, statusFilter, tagFilter, yearFilter])

  const visibleUnratedCount = filteredAnime.reduce(
    (count, item) => count + (item.score === null ? 1 : 0),
    0,
  )
  const totalPages = pageSize === 'all'
    ? 1
    : Math.max(1, Math.ceil((showcaseTotal ?? 0) / Number(pageSize)))
  const listStartIndex = pageSize === 'all'
    ? 0
    : (currentPage - 1) * Number(pageSize)

  const handlePageSizeChange = (nextPageSize) => {
    setPageSize(nextPageSize)
    setCurrentPage(1)
  }

  const handlePageChange = (nextPage) => {
    if (nextPage < 1 || nextPage > totalPages || nextPage === currentPage) return
    shouldScrollAfterPageChange.current = true
    setCurrentPage(nextPage)
  }

  const handleOpenDetail = (item) => {
    setSelectedItem(item)
    setIsModalOpen(true)
  }

  const closeModal = () => {
    setIsModalOpen(false)
    setSelectedItem(null)
    const params = new URLSearchParams(location.search)
    if (params.has('record')) {
      params.delete('record')
      navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true })
    }
  }

  const handleGetStarted = () => navigate('/dashboard')

  useGSAP(() => {
    if (!shouldAnimateInitialEntrance.current) {
      setIsContentReady(true)
      return undefined
    }

    const animatedTargets = gsap.utils.toArray('.memphis-header-piece, .memphis-stat-card')
    const contentGate = publicPageRef.current?.querySelector('.memphis-content-gate')
    gsap.set(animatedTargets, { willChange: 'transform, opacity' })
    if (contentGate) gsap.set(contentGate, { willChange: 'transform, opacity' })
    const entranceTimeline = gsap.timeline({
      onComplete: () => {
        gsap.set(animatedTargets, { clearProps: 'transform,opacity,willChange' })
        if (contentGate) {
          gsap.set(contentGate, { clearProps: 'transform,opacity,willChange' })
        }
        setIsContentReady(true)
      },
    })

    entranceTimeline.from('.memphis-header-piece', {
      y: -36,
      opacity: 0,
      duration: 0.48,
      stagger: 0.06,
      ease: 'back.out(1.45)',
    }, 0)
    entranceTimeline.from('.memphis-stat-card', {
      y: 38,
      scale: 0.94,
      opacity: 0,
      duration: 0.44,
      stagger: 0.05,
      ease: 'back.out(1.4)',
    }, 0.12)
    if (contentGate) {
      entranceTimeline
        .fromTo(
          contentGate,
          { scaleX: 0.18, autoAlpha: 0, transformOrigin: 'left center' },
          {
            scaleX: 1,
            autoAlpha: 1,
            duration: 0.32,
            ease: 'back.out(1.6)',
          },
          0.5,
        )
        .to(contentGate, {
          y: -5,
          autoAlpha: 0,
          duration: 0.16,
          ease: 'power2.in',
        }, '+=0.12')
    }

    return () => {
      entranceTimeline.kill()
      gsap.set(animatedTargets, { clearProps: 'transform,opacity,willChange' })
      if (contentGate) {
        gsap.set(contentGate, { clearProps: 'transform,opacity,willChange' })
      }
    }
  }, { scope: publicPageRef })

  useGSAP(() => {
    if (!isContentReady) return undefined
    if (!shouldAnimateInitialEntrance.current) {
      setIsControlsEntranceComplete(true)
      return undefined
    }

    const controlTargets = gsap.utils.toArray('.public-control-piece')
    if (!controlTargets.length) {
      hasPlayedPublicEntrance = true
      setIsControlsEntranceComplete(true)
      return undefined
    }

    gsap.set(controlTargets, { willChange: 'transform, opacity' })
    const controlsEntrance = gsap.fromTo(
      controlTargets,
      { y: 24, scale: 0.985, autoAlpha: 0 },
      {
        y: 0,
        scale: 1,
        autoAlpha: 1,
        duration: 0.36,
        stagger: 0.09,
        ease: 'back.out(1.35)',
        onComplete: () => {
          hasPlayedPublicEntrance = true
          gsap.set(controlTargets, {
            clearProps: 'transform,opacity,visibility,willChange',
          })
          setIsControlsEntranceComplete(true)
        },
      },
    )

    return () => {
      controlsEntrance.kill()
      gsap.set(controlTargets, {
        clearProps: 'transform,opacity,visibility,willChange',
      })
    }
  }, {
    scope: publicPageRef,
    dependencies: [isContentReady],
  })

  return (
    <RatingPreferencesContext.Provider value={statsData?.rating_preferences}><main
      ref={publicPageRef}
      className="memphis-public relative min-h-screen overflow-hidden bg-[#fff5ee] pb-3 text-black"
    >
      <div className="memphis-grid-texture pointer-events-none absolute inset-0" aria-hidden="true" />
      <div className="memphis-float-ring pointer-events-none absolute right-[-54px] top-[34rem] z-0 h-32 w-32 rounded-full border-[18px] border-black bg-[#4ecdc4]" aria-hidden="true" />
      <div className="memphis-float-triangle pointer-events-none absolute left-[-32px] top-[52rem] z-0 h-0 w-0" aria-hidden="true" />
      <div className="memphis-float-zigzag pointer-events-none absolute bottom-24 right-0 z-0 h-16 w-44" aria-hidden="true" />
      <Header
        onGetStarted={handleGetStarted}
        onViewFeatured={() => navigate('/featured')}
        onViewUniverse={() => navigate('/universe')}
      />

      <div className="relative z-20 mx-auto -mt-6 max-w-7xl px-4 sm:px-6 lg:px-8">
        <StatsSummary db={db} statsData={statsData} theme="memphis" />
        {curatedRecordIds && <p className="public-home-link-notice">当前展示首页主题指定的作品。<a href="/showcase">查看全部公开记录</a></p>}
        {detailError && <p className="public-home-link-notice" role="status">{detailError}</p>}
        {loadError && <div className="public-home-section-state" role="status">{loadError}<button type="button" onClick={() => setLoadAttempt(value => value + 1)}>重新读取</button></div>}
        {!isContentReady && (
          <div className="memphis-content-gate mb-7 border-4 border-black bg-white px-5 py-4 text-center text-sm font-black shadow-[7px_7px_0_0_#4ecdc4]">
            <i className="fa-solid fa-bolt mr-2 text-[#ff6b6b]"></i>
            正在展开番剧档案…
          </div>
        )}
        {isContentReady && (
          <div className="public-control-piece">
            <FilterBar
              db={db}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              tagFilter={tagFilter}
              setTagFilter={setTagFilter}
              yearFilter={yearFilter}
              setYearFilter={setYearFilter}
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              sortOrder={sortOrder}
              setSortOrder={setSortOrder}
              typeFilter={typeFilter}
              setTypeFilter={setTypeFilter}
              view={view}
              setView={setView}
              filteredCount={pageSize === 'all' ? filteredAnime.length : (showcaseTotal ?? 0)}
              customQuickFilters={showcaseQuickFilters}
              activeCustomFilterId={activeCustomFilterId}
              setActiveCustomFilterId={setActiveCustomFilterId}
              onResetPagination={() => handlePageSizeChange('all')}
              availableTags={filterOptions.tags}
              availableYears={filterOptions.years}
              theme="memphis"
            />
          </div>
        )}

        {isContentReady && (
          <div
            id="showcasePaginationTop"
            className="public-control-piece mb-5 grid grid-cols-2 scroll-mt-5 items-stretch gap-3"
          >
            <PageSizeSelector
              pageSize={pageSize}
              onChange={handlePageSizeChange}
              totalCount={showcaseTotal}
              isLoading={isShowcaseLoading}
              theme="memphis"
            />
            <PriorityNotice unratedCount={visibleUnratedCount} theme="memphis" />
          </div>
        )}

        {isContentReady && (
          <div className="public-control-piece mb-5 h-2 w-full border-2 border-black bg-[repeating-linear-gradient(135deg,#111_0,#111_8px,#ffe66d_8px,#ffe66d_16px)]"></div>
        )}

        {isRecordsReady && filteredAnime.length > 0 && view === 'list' && (
          <AnimeList
            items={filteredAnime}
            sortOrder={sortOrder}
            setSortOrder={setSortOrder}
            onOpenDetail={handleOpenDetail}
            startIndex={listStartIndex}
            theme="memphis"
          />
        )}
        {isRecordsReady && filteredAnime.length > 0 && view === 'grid' && (
          <AnimeGrid items={filteredAnime} onOpenDetail={handleOpenDetail} theme="memphis" />
        )}

        {isRecordsReady && !isShowcaseLoading && !loadError && filteredAnime.length === 0 && (
          <div id="noResults" className="relative overflow-hidden border-4 border-black bg-white px-5 py-14 text-center shadow-[9px_9px_0_#ff6b6b]">
            <span className="absolute -left-7 -top-7 h-20 w-20 rotate-12 border-4 border-black bg-[#4ecdc4]" aria-hidden="true"></span>
            <span className="absolute -bottom-8 -right-5 h-20 w-20 rounded-full border-4 border-black bg-[#ff8fab]" aria-hidden="true"></span>
            <span className="relative mx-auto flex h-20 w-20 -rotate-3 items-center justify-center border-4 border-black bg-[#ffe66d] text-3xl text-black shadow-[6px_6px_0_#111]">
              <i className="fa-solid fa-magnifying-glass-minus"></i>
            </span>
            <h3 className="relative mt-6 text-2xl font-black text-black">没有找到匹配的番剧</h3>
            <p className="relative mt-2 inline-block border-2 border-black bg-[#fff5ee] px-4 py-2 text-sm font-bold text-zinc-600 shadow-[3px_3px_0_#4ecdc4]">
              尝试调整过滤条件，或搜索更精准的内容。
            </p>
          </div>
        )}

        {isRecordsReady && pageSize !== 'all' && showcaseTotal > 0 && (
          <PageNavigation
            currentPage={currentPage}
            totalPages={totalPages}
            hasPrevious={hasPreviousPage}
            hasNext={hasNextPage}
            isLoading={isShowcaseLoading}
            onPageChange={handlePageChange}
          />
        )}
      </div>

      <DetailModal
        selectedItem={isModalOpen ? selectedItem : null}
        closeModal={closeModal}
      />
      <BackToTop isModalOpen={isModalOpen} theme="memphis" />
    </main></RatingPreferencesContext.Provider>
  )
}

export default ShowcasePage

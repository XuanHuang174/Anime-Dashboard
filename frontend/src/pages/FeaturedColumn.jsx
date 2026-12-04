import { usePublicBrowseState } from '../hooks/usePublicHistory.js'
import PersonalScore from '../components/PersonalScore.jsx'
import { ratingForScore, RATING_COLORS } from '../utils/ratingPreferences.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import { useNavigate, useSearchParams } from 'react-router-dom'
import api from '../api/api.js'
import usePublicReturn from '../hooks/usePublicReturn.js'
import BackToTop from '../components/BackToTop.jsx'
import DetailModal from '../components/DetailModal.jsx'
import FilterBar from '../components/FilterBar.jsx'
import P5PopArtwork from '../components/P5PopArtwork.jsx'
import {
  comparePeriod,
  getCoverSrc,
  getTagClass,
} from '../utils/animeDisplay.js'
import {
  formatAiringPeriod,
  mapFeaturedSubmission,
} from '../utils/featuredDisplay.js'
import { matchesCustomQuickFilter } from '../utils/quickFilter.js'
import { loadCompleteQuickFilters } from '../utils/quickFilterOrder.js'

gsap.registerPlugin(useGSAP)

const FEATURED_CHARACTER_URL = '/renako.png'


function FeaturedColumn() {
  const returnTarget = usePublicReturn()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const entryId = searchParams.get('entry')
  const [entryError, setEntryError] = useState('')
  const [cardsSettled, setCardsSettled] = useState(false)
  const [highlightId, setHighlightId] = useState('')
  const locatedEntry = useRef('')
  const pageRef = useRef(null)
  const cardsRef = useRef(null)
  const hasAnimatedCards = useRef(false)
  const [isPageIntroComplete, setIsPageIntroComplete] = useState(false)
  const [db, setDb] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selectedItem, setSelectedItem] = useState(null)
  const [searchQuery, setSearchQuery] = usePublicBrowseState('searchQuery', '')
  const [tagFilter, setTagFilter] = usePublicBrowseState('tagFilter', 'all')
  const [yearFilter, setYearFilter] = usePublicBrowseState('yearFilter', 'all')
  const [statusFilter, setStatusFilter] = usePublicBrowseState('statusFilter', 'all')
  const [sortOrder, setSortOrder] = usePublicBrowseState('sortOrder', 'date-desc')
  const [typeFilter, setTypeFilter] = usePublicBrowseState('typeFilter', 'all')
  const [featuredQuickFilters, setFeaturedQuickFilters] = useState([])
  const [activeCustomFilterId, setActiveCustomFilterId] = usePublicBrowseState('activeCustomFilterId', null)

  useEffect(() => {
    setEntryError('')
    setSelectedItem(null)
    if (!entryId) return undefined
    if (!/^[1-9]\d{0,9}$/.test(entryId)) { setEntryError('这份推荐链接不完整，请从列表重新选择。'); return undefined }
    locatedEntry.current = ''
    return undefined
  }, [entryId])


  const closeDetail = () => {
    setSelectedItem(null)
    if (entryId) {
      const params = new URLSearchParams(searchParams)
      params.delete('entry')
      setSearchParams(params, { replace: true })
    }
  }

  useEffect(() => {
    const controller = new AbortController()

    const loadFeaturedColumns = async () => {
      setIsLoading(true)
      setLoadError('')
      try {
        const loadSubmissions = async () => {
          const submissions = []
          let page = 1
          let hasNext = true

          while (hasNext) {
            const response = await api.get('featured/', {
              params: { page, page_size: 100 },
              signal: controller.signal,
            })
            const payload = response.data
            if (Array.isArray(payload)) {
              submissions.push(...payload)
              hasNext = false
            } else {
              submissions.push(...(payload.results ?? []))
              hasNext = Boolean(payload.next)
              page += 1
            }
          }

          return submissions
        }

        const [filtersResponse, submissions] = await Promise.all([
          loadCompleteQuickFilters(api, 'featured-filters/', controller.signal),
          loadSubmissions(),
        ])
        const filtersPayload = filtersResponse.data
        setDb(submissions.map(mapFeaturedSubmission))
        setFeaturedQuickFilters(
          Array.isArray(filtersPayload)
            ? filtersPayload
            : filtersPayload.results ?? [],
        )
      } catch (error) {
        if (error.code !== 'ERR_CANCELED') {
          setLoadError('精选专栏暂时未能加载，请稍后再试。')
        }
      } finally {
        if (!controller.signal.aborted) setIsLoading(false)
      }
    }

    loadFeaturedColumns()
    return () => controller.abort()
  }, [])

  const availableTags = useMemo(
    () => [...new Set(db.flatMap((item) => item.tags))].sort(),
    [db],
  )
  const availableYears = useMemo(
    () => [...new Set(
      db
        .map((item) => item.rawSubmission.year)
        .filter(Boolean)
        .map(String),
    )].sort((a, b) => Number(b) - Number(a)),
    [db],
  )

  const filteredColumns = useMemo(() => {
    const search = searchQuery.trim().toLowerCase()
    const activeQuickFilter = featuredQuickFilters.find(
      (filter) => filter.id === activeCustomFilterId,
    )
    return db
      .filter((item) => {
        const matchesName = !search
          || item.title.toLowerCase().includes(search)
          || item.japaneseTitle.toLowerCase().includes(search)
        const matchesTag = tagFilter === 'all' || item.tags.includes(tagFilter)
        const matchesYear = yearFilter === 'all'
          || String(item.rawSubmission.year) === yearFilter
        const matchesStatus = statusFilter === 'all' || item.status === statusFilter
        return matchesName
          && matchesTag
          && matchesYear
          && matchesStatus
          && matchesCustomQuickFilter(item, activeQuickFilter)
      })
      .sort((left, right) => {
        if (sortOrder === 'score-desc') return (right.score ?? -1) - (left.score ?? -1)
        if (sortOrder === 'score-asc') return (left.score ?? 11) - (right.score ?? 11)
        if (sortOrder === 'date-asc') return comparePeriod(left.period, right.period)
        return comparePeriod(right.period, left.period)
      })
  }, [
    activeCustomFilterId,
    db,
    featuredQuickFilters,
    searchQuery,
    sortOrder,
    statusFilter,
    tagFilter,
    yearFilter,
  ])

  useEffect(() => {
    if (!entryId || !/^[1-9]\d{0,9}$/.test(entryId) || isLoading || !isPageIntroComplete || loadError) return undefined
    const item = db.find(row => String(row.id) === entryId)
    if (!item) { setEntryError('这份推荐可能已经撤下，你仍可浏览其他精选内容。'); return undefined }
    if (!filteredColumns.some(row => String(row.id) === entryId)) { locatedEntry.current = ''; setEntryError('目标内容不在当前筛选范围内，请清除筛选后定位。'); return undefined }
    setEntryError('')
    if (!cardsSettled || locatedEntry.current === entryId) return undefined
    const target = pageRef.current.querySelector(`[data-entry-id="${entryId}"]`)
    if (!target) return undefined
    setEntryError('')
    const frame = requestAnimationFrame(() => {
      locatedEntry.current = entryId
      target.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
      target.focus({ preventScroll: true })
      setHighlightId(entryId)
    })
    const timer = setTimeout(() => setHighlightId(''), 2200)
    return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [entryId, isLoading, isPageIntroComplete, cardsSettled, db, filteredColumns, loadError])

  useGSAP(() => {
    const reduceMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches
    const leftPanel = '.featured-crash-left'
    const rightPanel = '.featured-crash-right'
    const artwork = '.featured-pop-art'
    const headerItems = '.featured-header-reveal'
    const filterStage = '.featured-filter-stage'

    if (reduceMotion) {
      gsap.set(
        [leftPanel, rightPanel, artwork, headerItems, filterStage],
        { clearProps: 'all' },
      )
      setIsPageIntroComplete(true)
      return undefined
    }

    gsap.set([leftPanel, rightPanel, artwork, filterStage], {
      willChange: 'transform, opacity',
    })

    const timeline = gsap.timeline({
      defaults: { force3D: true },
      onComplete: () => {
        gsap.set(
          [leftPanel, rightPanel, artwork, headerItems, filterStage],
          {
            clearProps: 'transform,opacity,visibility,willChange',
          },
        )
        setIsPageIntroComplete(true)
      },
    })

    timeline
      .fromTo(
        leftPanel,
        { xPercent: -100 },
        { xPercent: 0, duration: 0.48, ease: 'power4.out' },
        0,
      )
      .fromTo(
        rightPanel,
        { xPercent: 100 },
        { xPercent: 0, duration: 0.48, ease: 'power4.out' },
        0,
      )
      .fromTo(
        artwork,
        { autoAlpha: 0, scale: 0.2, rotation: 30, x: 90, y: 24 },
        {
          autoAlpha: 1,
          scale: 1,
          rotation: 0,
          x: 0,
          y: 0,
          duration: 0.64,
          ease: 'back.out(2)',
        },
        0.34,
      )
      .fromTo(
        headerItems,
        { autoAlpha: 0, y: 46, rotation: -1.5 },
        {
          autoAlpha: 1,
          y: 0,
          rotation: 0,
          duration: 0.34,
          stagger: 0.045,
          ease: 'back.out(1.7)',
        },
        0.43,
      )
      .fromTo(
        filterStage,
        { autoAlpha: 0, y: 150 },
        {
          autoAlpha: 1,
          y: 0,
          duration: 0.46,
          ease: 'back.out(1.45)',
        },
        0.72,
      )

    return () => timeline.kill()
  }, { scope: pageRef })

  useGSAP(() => {
    if (
      isLoading
      || !isPageIntroComplete
      || hasAnimatedCards.current
      || !filteredColumns.length
    ) return undefined
    hasAnimatedCards.current = true

    const cards = gsap.utils.toArray('.featured-column-card')
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      gsap.set(cards, { clearProps: 'all' })
      setCardsSettled(true)
      return undefined
    }

    gsap.set(cards, { willChange: 'transform, opacity' })
    const animation = gsap.fromTo(
      cards,
      { y: 150, scale: 0.92, rotation: -1.5, autoAlpha: 0 },
      {
        y: 0,
        scale: 1,
        rotation: 0,
        autoAlpha: 1,
        duration: 0.52,
        stagger: 0.1,
        ease: 'back.out(1.5)',
        onComplete: () => {
          setCardsSettled(true)
          gsap.set(cards, {
            clearProps: 'transform,opacity,visibility,willChange',
          })
        },
      },
    )
    return () => animation.kill()
  }, {
    scope: cardsRef,
    dependencies: [isLoading, isPageIntroComplete],
  })

  return (
    <main
      ref={pageRef}
      className="memphis-public memphis-featured relative min-h-screen overflow-hidden bg-[#fff5ee] pb-10 text-black"
    >
      {entryError && <p className="public-home-link-notice" role="status">{entryError}{db.some(row => String(row.id) === entryId) && <button type="button" onClick={() => { setSearchQuery(''); setTagFilter('all'); setYearFilter('all'); setStatusFilter('all'); setTypeFilter('all'); setActiveCustomFilterId(null) }}>清除筛选并定位</button>}</p>}
      <div className="memphis-grid-texture pointer-events-none absolute inset-0" aria-hidden="true" />

      <header className="featured-column-header relative z-10 overflow-visible border-b-4 border-black">
        <div className="featured-crash-left absolute inset-0 bg-[#ffe66d]" aria-hidden="true" />
        <div className="featured-crash-right absolute inset-y-0 right-0 w-[48%] -skew-x-12 border-l-4 border-black bg-[#ff2f92]" aria-hidden="true" />
        <div className="featured-crash-right absolute right-[28%] top-9 h-20 w-20 rotate-12 border-4 border-black bg-white shadow-[6px_6px_0_#111]" aria-hidden="true" />
        <P5PopArtwork
          src={FEATURED_CHARACTER_URL}
          alt="精选专栏波普人物占位立绘"
          eyebrow="X：@yng_hoti"
          className="featured-pop-art -bottom-7 right-[1.5%] h-[108%] w-[34%]"
        />

        <div className="relative mx-auto max-w-[1500px] px-4 py-8 sm:px-6 lg:px-8 lg:py-11">
          <button
            type="button"
            onClick={returnTarget.back}
            className="featured-header-reveal mb-7 inline-flex items-center gap-2 rounded-full border-4 border-black bg-white px-5 py-2.5 text-sm font-black shadow-[5px_5px_0_#111] active:translate-x-[5px] active:translate-y-[5px] active:shadow-none"
          >
            <i className="fa-solid fa-arrow-left" aria-hidden="true"></i>
            {returnTarget.label}
          </button>

          <div className="max-w-4xl lg:max-w-[62%]">
            <span className="featured-header-reveal inline-flex -rotate-2 border-[3px] border-black bg-[#4ecdc4] px-3 py-1 text-xs font-black tracking-[0.2em] shadow-[4px_4px_0_#111]">
              EDITOR&apos;S CHOICE / CURATED STORIES
            </span>
            <h1 className="featured-header-reveal mt-5 flex flex-wrap items-end gap-3 text-5xl font-black tracking-[-0.06em] sm:text-7xl lg:text-8xl">
              <span className="border-4 border-black bg-black px-4 py-2 text-white">精选</span>
              <span className="border-4 border-black bg-[#ff8fab] px-4 py-2 text-black shadow-[8px_8px_0_#111]">专栏</span>
            </h1>
            <p className="featured-header-reveal mt-6 max-w-2xl border-l-[10px] border-black bg-white px-5 py-3 text-sm font-black leading-7 shadow-[6px_6px_0_#4ecdc4] sm:text-base">
              不追求千篇一律的标准答案。这里收录来自各位同好们的真实观看体验与长篇表达。
            </p>
          </div>
        </div>
      </header>

      <div className="relative z-20 mx-auto max-w-[1500px] px-4 sm:px-6 lg:px-8">
        <div className="featured-filter-stage -mt-1">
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
            view="grid"
            setView={() => {}}
            filteredCount={filteredColumns.length}
            customQuickFilters={featuredQuickFilters}
            activeCustomFilterId={activeCustomFilterId}
            setActiveCustomFilterId={setActiveCustomFilterId}
            availableTags={availableTags}
            availableYears={availableYears}
            enablePosterViewHint={false}
            showViewToggle={false}
            theme="memphis"
          />
        </div>

        {isLoading && (
          <div className="border-4 border-black bg-[#4ecdc4] p-8 text-center text-lg font-black shadow-[8px_8px_0_#111]">
            <i className="fa-solid fa-spinner mr-3 animate-spin"></i>
            正在翻阅精选手账……
          </div>
        )}

        {!isLoading && loadError && (
          <div role="alert" className="border-4 border-black bg-[#ff6b6b] p-8 text-center font-black shadow-[8px_8px_0_#111]">
            <i className="fa-solid fa-triangle-exclamation mr-2"></i>
            {loadError}
          </div>
        )}

        {!isLoading && !loadError && filteredColumns.length === 0 && (
          <div className="border-4 border-black bg-white p-12 text-center shadow-[8px_8px_0_#ff2f92]">
            <span className="mx-auto mb-5 flex h-16 w-16 rotate-3 items-center justify-center border-4 border-black bg-[#ffe66d] text-2xl shadow-[5px_5px_0_#111]">
              <i className="fa-solid fa-book-open"></i>
            </span>
            <h2 className="text-2xl font-black">暂时没有匹配的精选专栏</h2>
            <p className="mt-2 text-sm font-bold text-zinc-600">换个关键词或筛选条件再看看。</p>
          </div>
        )}

        {isPageIntroComplete
          && !isLoading
          && !loadError
          && filteredColumns.length > 0 && (
          <div ref={cardsRef} className="grid grid-cols-1 gap-8 xl:grid-cols-2">
            {filteredColumns.map((item, index) => {
              const score = item.score ?? 0
              return (
                <article
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedItem(item)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedItem(item)
                    }
                  }}
                  data-entry-id={item.id}
                  className={`featured-column-card${highlightId === String(item.id) ? ' is-home-target' : ''} group grid min-h-[430px] cursor-pointer overflow-hidden border-4 border-black bg-white shadow-[10px_10px_0_#111] outline-none active:translate-x-[7px] active:translate-y-[7px] active:shadow-none md:grid-cols-[42%_58%] ${index % 2 ? 'xl:-rotate-[0.35deg]' : 'xl:rotate-[0.35deg]'}`}
                >
                  <div className="relative min-h-[350px] overflow-hidden border-b-4 border-black bg-[#ffe66d] md:min-h-0 md:border-b-0 md:border-r-4">
                    <img
                      src={getCoverSrc(item)}
                      alt={`${item.title}海报`}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.025]"
                    />
                    <span className={`memphis-status memphis-status-${item.status} absolute bottom-4 left-4 px-3 py-1 text-xs font-black`}>
                      {item.statusLabel}
                    </span>
                  </div>

                  <div className="flex min-w-0 flex-col p-5 sm:p-6">
                    <div className="mb-4 flex w-fit -rotate-1 items-center gap-2 border-[3px] border-black bg-[#4ecdc4] p-1.5 pr-3 text-xs font-black shadow-[4px_4px_0_#111]">
                      {item.authorAvatar ? (
                        <img
                          src={item.authorAvatar}
                          alt={`${item.authorName}的头像`}
                          className="h-9 w-9 border-2 border-black bg-white object-cover"
                        />
                      ) : (
                        <span className="flex h-9 w-9 items-center justify-center border-2 border-black bg-white">
                          <i className="fa-solid fa-user-pen"></i>
                        </span>
                      )}
                      <span>由 <strong className="text-white">{item.authorName}</strong> 撰写</span>
                    </div>

                    <h2 className="text-2xl font-black leading-tight tracking-tight sm:text-3xl">
                      {item.title}
                    </h2>
                    <p className="mt-1 line-clamp-1 text-xs font-bold text-zinc-500">
                      {item.japaneseTitle || ' '}
                    </p>

                    <div className="mt-4 grid grid-cols-[auto_1fr] items-center gap-3">
                      <span className="border-[3px] border-black bg-[#ffe66d] px-3 py-1 text-sm font-black shadow-[3px_3px_0_#111]">
                        {formatAiringPeriod(item.period)}
                      </span>
                      <div className="border-[3px] border-black bg-[#fff5ee] p-2 shadow-[3px_3px_0_#ff2f92]">
                        <div className="mb-1 flex items-center justify-between text-xs font-black">
                          <span>主观评分</span>
                          <span className="inline-flex bg-white px-1.5 text-base"><PersonalScore score={item.score} preferences={item.ratingPreferences} suffix /></span>
                        </div>
                        <div className="h-3 overflow-hidden border-2 border-black bg-white">
                          <div
                            className="h-full bg-[#ff2f92]"
                            style={{ width: `${Math.max(0, Math.min(100, score * 10))}%`, backgroundColor: RATING_COLORS[ratingForScore(item.score, item.ratingPreferences)?.color || 'pink'].color }}
                          />
                        </div>
                      </div>
                    </div>

                    <p
                      className="mt-5 max-h-[232px] min-h-[150px] flex-1 whitespace-pre-wrap break-words overflow-y-auto border-l-[7px] border-black bg-[#fff5ee] px-4 py-3 text-sm font-bold leading-7 text-zinc-700 custom-scrollbar"
                      onClick={(event) => event.stopPropagation()}
                    >
                      {item.review || '这位主理人暂时没有留下长评。'}
                    </p>

                    <div className="mt-5 flex flex-wrap gap-2">
                      {item.tags.map((tag, tagIndex) => (
                        <span
                          key={tag}
                          className={`memphis-sticker ${tagIndex % 2 ? 'rotate-1' : '-rotate-1'} rounded-full px-3 py-1 text-xs font-black ${getTagClass(tag, item.tagColors?.[tag])}`}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      <DetailModal
        selectedItem={selectedItem}
        closeModal={closeDetail}
      />
      <BackToTop isModalOpen={Boolean(selectedItem)} theme="memphis" />
    </main>
  )
}

export default FeaturedColumn

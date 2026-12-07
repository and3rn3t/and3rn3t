/**
 * Navigation Module
 * In-page anchor scrolling and active-section highlighting
 */

import { debug } from './debug.js';

// Plain in-page section anchors (#about); excludes #post/<slug> and #project/<slug>
const SECTION_HASH = /^#[A-Za-z][\w-]*$/;

// Navigation configuration
const CONFIG = {
    scrollOffset: 80, // fallback for a section's scroll-margin-top
    // The spy band starts this far below where a section lands, or it also holds the edge of the
    // one above, and Experience could be marked Projects
    bandGap: 16,
    activeClass: 'active',
};

export class NavigationManager {
    constructor() {
        this.navLinks = [];
        this.sections = [];
        this.currentSection = null;
        this.isInitialized = false;
    }

    init() {
        if (this.isInitialized) return;

        debug.log('[Navigation] Initializing navigation manager...');

        this.navLinks = document.querySelectorAll('nav a[href^="#"], .nav-links a[href^="#"]');
        this.sections = document.querySelectorAll('section[id]');

        this.setupSmoothScrolling();
        this.setupActiveStates();

        this.isInitialized = true;
        debug.log('[Navigation] Navigation manager initialized');
    }

    // ========================================
    // Smooth Scrolling
    // ========================================

    setupSmoothScrolling() {
        // Handle anchor links
        document.addEventListener('click', e => {
            const link = e.target.closest('a[href^="#"]');
            if (!link) return;

            const targetId = link.getAttribute('href');
            if (targetId === '#' || targetId === '#top') {
                e.preventDefault();
                this.scrollToTop();
                return;
            }

            // Only plain #section-id links; #post/slug and #project/slug have their own handlers
            if (!SECTION_HASH.test(targetId)) return;

            const target = document.querySelector(targetId);
            if (target) {
                e.preventDefault();
                this.scrollToElement(target);

                // Update URL without jumping
                history.pushState(null, '', targetId);
            }
        });

        // Handle initial hash on page load
        if (SECTION_HASH.test(globalThis.location.hash)) {
            setTimeout(() => {
                const target = document.querySelector(globalThis.location.hash);
                if (target) {
                    this.scrollToElement(target);
                }
            }, 100);
        }
    }

    // Smooth vs. instant comes from CSS scroll-behavior (off under prefers-reduced-motion);
    // the fixed-navbar offset comes from scroll-margin-top on the sections.
    scrollToElement(element) {
        element.scrollIntoView({ block: 'start' });

        // Focus the element for accessibility
        element.setAttribute('tabindex', '-1');
        element.focus({ preventScroll: true });
    }

    scrollToTop() {
        globalThis.scrollTo({ top: 0 });
    }

    // ========================================
    // Active States
    // ========================================

    setupActiveStates() {
        if (this.sections.length === 0 || this.navLinks.length === 0) return;

        // Use Intersection Observer for section tracking
        const observer = new IntersectionObserver(
            entries => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        this.setActiveSection(entry.target.id);
                    }
                });
            },
            {
                // A band just under the navbar; a section is current while it overlaps the band.
                // (A height-based threshold never fires for sections taller than the band.)
                threshold: 0,
                rootMargin: `-${this.#landingLine() + CONFIG.bandGap}px 0px -60% 0px`,
            }
        );

        this.sections.forEach(section => {
            observer.observe(section);
        });
    }

    /** Where a section lands after a jump to it, in px from the top. */
    #landingLine() {
        const margin = Number.parseFloat(getComputedStyle(this.sections[0]).scrollMarginTop);
        return Number.isFinite(margin) && margin > 0 ? margin : CONFIG.scrollOffset;
    }

    setActiveSection(sectionId) {
        if (this.currentSection === sectionId) return;

        this.currentSection = sectionId;

        // Update nav links
        this.navLinks.forEach(link => {
            const href = link.getAttribute('href');
            if (href === `#${sectionId}`) {
                link.classList.add(CONFIG.activeClass);
                link.setAttribute('aria-current', 'location');
            } else {
                link.classList.remove(CONFIG.activeClass);
                link.removeAttribute('aria-current');
            }
        });

        debug.log('[Navigation] Active section:', sectionId);
    }
}

// Create singleton instance
export const navigationManager = new NavigationManager();

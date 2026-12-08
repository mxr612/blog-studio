(function () {
    'use strict';

    function initCitations() {
        var prose = document.querySelector('[data-blog-prose]');
        if (!prose) return;

        var refByKey = Object.create(null);
        prose.querySelectorAll('.references-list li.reference-item[data-cite-key]').forEach(function (li) {
            var key = li.getAttribute('data-cite-key') || '';
            if (key) refByKey[key] = li;
        });

        var activeTarget = null;
        function highlightTarget(el) {
            if (!el) return;
            if (activeTarget) activeTarget.classList.remove('is-cited-highlight');
            activeTarget = el;
            el.classList.add('is-cited-highlight');
            setTimeout(function () {
                if (activeTarget === el) {
                    el.classList.remove('is-cited-highlight');
                    activeTarget = null;
                }
            }, 1800);
        }

        prose.addEventListener('click', function (ev) {
            var link = ev.target && ev.target.closest ? ev.target.closest('a.citation-link, a.reference-backlink') : null;
            if (!link) return;
            var href = link.getAttribute('href') || '';
            if (!href.startsWith('#') || href.length < 2) return;
            var target = document.getElementById(href.slice(1));
            if (!target) return;
            ev.preventDefault();
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            highlightTarget(target);
        });

        var popover = document.createElement('div');
        popover.className = 'cite-popover';
        popover.setAttribute('role', 'tooltip');
        popover.hidden = true;
        document.body.appendChild(popover);

        var hideTimer = null;
        function scheduleHide() {
            clearTimeout(hideTimer);
            hideTimer = setTimeout(function () {
                popover.hidden = true;
            }, 140);
        }

        function showForLink(link) {
            var keysRaw = link.getAttribute('data-cite-key') || '';
            var keys = keysRaw.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
            var matchedBodies = [];
            keys.forEach(function (k) {
                var li = refByKey[k];
                if (li) {
                    var body = li.querySelector('.reference-body');
                    if (body) matchedBodies.push(body);
                }
            });
            if (!matchedBodies.length) {
                var href = link.getAttribute('href') || '';
                if (href.startsWith('#')) {
                    var li = document.getElementById(href.slice(1));
                    var body = li ? li.querySelector('.reference-body') : null;
                    if (body) matchedBodies.push(body);
                }
            }
            if (!matchedBodies.length) return;

            clearTimeout(hideTimer);
            popover.innerHTML = '';
            matchedBodies.forEach(function (body) {
                var item = document.createElement('div');
                item.className = 'cite-popover__item';
                item.appendChild(body.cloneNode(true));
                popover.appendChild(item);
            });

            popover.hidden = false;
            var rect = link.getBoundingClientRect();
            var popRect = popover.getBoundingClientRect();
            var top = window.scrollY + rect.bottom + 8;
            if (rect.bottom + popRect.height + 16 > window.innerHeight && rect.top - popRect.height - 12 > 0) {
                top = window.scrollY + rect.top - popRect.height - 8;
            }
            var left = window.scrollX + rect.left;
            var maxLeft = window.scrollX + document.documentElement.clientWidth - popRect.width - 16;
            popover.style.top = Math.max(8, top) + 'px';
            popover.style.left = Math.max(8, Math.min(left, maxLeft)) + 'px';
        }

        popover.addEventListener('mouseenter', function () { clearTimeout(hideTimer); });
        popover.addEventListener('mouseleave', scheduleHide);

        prose.querySelectorAll('a.citation-link').forEach(function (link) {
            link.addEventListener('mouseenter', function () { showForLink(link); });
            link.addEventListener('focusin', function () { showForLink(link); });
            link.addEventListener('mouseleave', scheduleHide);
            link.addEventListener('focusout', scheduleHide);
        });
    }

    function boot() {
        initCitations();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();

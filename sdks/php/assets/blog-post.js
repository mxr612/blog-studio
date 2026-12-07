(function () {
    'use strict';

    function renderMath() {
        if (!window.katex || typeof window.katex.render !== 'function') return;
        var nodes = document.querySelectorAll('[data-blog-prose] .math-block, [data-blog-prose] .math-inline');
        nodes.forEach(function (el) {
            var isDisplay = el.getAttribute('data-math-display') === 'true' || el.classList.contains('math-block');
            var raw = (el.textContent || '').trim();
            if (isDisplay && raw.startsWith('$$') && raw.endsWith('$$') && raw.length >= 4) {
                raw = raw.slice(2, -2).trim();
            } else if (!isDisplay && raw.startsWith('$') && raw.endsWith('$') && raw.length >= 2) {
                raw = raw.slice(1, -1).trim();
            }
            try {
                window.katex.render(raw, el, { displayMode: isDisplay, throwOnError: false });
                el.classList.add('is-rendered');
            } catch (e) {
                // Keep plain LaTeX fallback when expression cannot be parsed.
            }
        });
    }

    function renderMermaid() {
        if (!window.mermaid || typeof window.mermaid.render !== 'function') return;
        var blocks = document.querySelectorAll('[data-blog-prose] .mermaid-block');
        if (!blocks.length) return;

        var themeAttr = document.documentElement.getAttribute('data-theme');
        var isDark = themeAttr === 'dark' || (!themeAttr && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
        try {
            window.mermaid.initialize({
                startOnLoad: false,
                securityLevel: 'strict',
                theme: isDark ? 'dark' : 'neutral'
            });
        } catch (e) {
            return;
        }

        blocks.forEach(function (block, idx) {
            var codeEl = block.querySelector('pre.mermaid-source code.language-mermaid');
            if (!codeEl) return;
            var src = (codeEl.textContent || '').trim();
            if (!src) return;
            Promise.resolve(window.mermaid.render('blog-mermaid-' + idx + '-' + Date.now(), src))
                .then(function (result) {
                    if (!result || typeof result.svg !== 'string') return;
                    var holder = document.createElement('div');
                    holder.className = 'mermaid-svg';
                    holder.innerHTML = result.svg;
                    if (typeof result.bindFunctions === 'function') {
                        result.bindFunctions(holder);
                    }
                    block.innerHTML = '';
                    block.appendChild(holder);
                    block.classList.add('is-rendered');
                })
                .catch(function () {
                    // Keep raw source pre fallback if Mermaid fails to render.
                });
        });
    }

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

    function initLightbox(closeLabel) {
        var imgs = document.querySelectorAll('[data-blog-prose] img, .post-cover');
        if (!imgs.length) return;

        var overlay = document.createElement('div');
        overlay.className = 'blog-lightbox';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.hidden = true;

        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'blog-lightbox__close';
        closeBtn.setAttribute('aria-label', closeLabel || 'Close');
        closeBtn.textContent = '×';

        var imgEl = document.createElement('img');
        imgEl.className = 'blog-lightbox__img';
        imgEl.alt = '';

        var caption = document.createElement('p');
        caption.className = 'blog-lightbox__caption';

        overlay.appendChild(closeBtn);
        overlay.appendChild(imgEl);
        overlay.appendChild(caption);
        document.body.appendChild(overlay);

        var prevFocus = null;
        function closeLightbox() {
            overlay.hidden = true;
            imgEl.src = '';
            document.body.style.overflow = '';
            if (prevFocus && typeof prevFocus.focus === 'function') {
                prevFocus.focus();
                prevFocus = null;
            }
        }

        closeBtn.addEventListener('click', closeLightbox);
        overlay.addEventListener('click', function (ev) {
            if (ev.target === overlay) closeLightbox();
        });
        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && !overlay.hidden) closeLightbox();
        });

        imgs.forEach(function (img) {
            if (img.closest('a')) return;
            img.classList.add('is-zoomable');
            img.tabIndex = 0;
            function open() {
                prevFocus = img;
                imgEl.src = img.currentSrc || img.src;
                imgEl.alt = img.alt || '';
                caption.textContent = img.alt || '';
                caption.hidden = !img.alt;
                overlay.hidden = false;
                document.body.style.overflow = 'hidden';
                closeBtn.focus();
            }
            img.addEventListener('click', open);
            img.addEventListener('keydown', function (ev) {
                if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    open();
                }
            });
        });
    }

    function toHex(buffer) {
        var bytes = new Uint8Array(buffer);
        var out = '';
        for (var i = 0; i < bytes.length; i += 1) {
            out += bytes[i].toString(16).padStart(2, '0');
        }
        return out;
    }

    async function solvePowChallenge(challenge) {
        if (!window.crypto || !window.crypto.subtle || typeof TextEncoder === 'undefined') {
            throw new Error('WebCrypto SHA-256 is unavailable in this context');
        }
        var encoder = new TextEncoder();
        var maxNum = Number(challenge.maxNumber) || 0;
        var target = String(challenge.challenge || '');
        var salt = String(challenge.salt || '');
        var batch = 2500;

        for (var n = 0; n <= maxNum; n += 1) {
            var digest = await window.crypto.subtle.digest('SHA-256', encoder.encode(salt + ':' + n));
            if (toHex(digest) === target) {
                return n;
            }
            if (n > 0 && n % batch === 0) {
                await new Promise(function (resolve) { setTimeout(resolve, 0); });
            }
        }
        throw new Error('Failed to solve verification challenge');
    }

    function safeHttpUrl(raw) {
        if (typeof raw !== 'string') return null;
        var trimmed = raw.trim();
        return /^https?:\/\//i.test(trimmed) ? trimmed : null;
    }

    function createCommentBody(text) {
        var container = document.createElement('div');
        container.className = 'comment-body';
        var lines = String(text || '').split(/\r?\n/);
        lines.forEach(function (line, idx) {
            if (idx > 0) container.appendChild(document.createElement('br'));
            container.appendChild(document.createTextNode(line));
        });
        return container;
    }

    function renderCommentsList(listEl, countEl, comments, i18n) {
        listEl.innerHTML = '';
        if (countEl) countEl.textContent = String(comments.length);
        if (!comments.length) {
            var empty = document.createElement('p');
            empty.className = 'comments-empty';
            empty.textContent = i18n.empty || '';
            listEl.appendChild(empty);
            return;
        }

        var tops = [];
        var repliesMap = Object.create(null);
        comments.forEach(function (c) {
            if (c.parentId) {
                if (!repliesMap[c.parentId]) repliesMap[c.parentId] = [];
                repliesMap[c.parentId].push(c);
            } else {
                tops.push(c);
            }
        });

        tops.forEach(function (comment) {
            var article = document.createElement('article');
            article.className = 'comment-item';
            article.id = 'comment-' + String(comment.id || '');

            var meta = document.createElement('header');
            meta.className = 'comment-meta';
            var href = safeHttpUrl(comment.url);
            if (href) {
                var a = document.createElement('a');
                a.className = 'comment-author comment-author--link';
                a.href = href;
                a.rel = 'nofollow noopener noreferrer ugc';
                a.target = '_blank';
                a.textContent = comment.author || 'Anonymous';
                meta.appendChild(a);
            } else {
                var span = document.createElement('span');
                span.className = 'comment-author';
                span.textContent = comment.author || 'Anonymous';
                meta.appendChild(span);
            }
            var time = document.createElement('time');
            time.className = 'comment-date';
            time.dateTime = comment.createdAt || '';
            time.textContent = String(comment.createdAt || '').slice(0, 10);
            meta.appendChild(time);

            article.appendChild(meta);
            article.appendChild(createCommentBody(comment.body));

            var replies = repliesMap[comment.id] || [];
            if (replies.length) {
                var repliesWrap = document.createElement('div');
                repliesWrap.className = 'comment-replies';
                replies.forEach(function (reply) {
                    var rDiv = document.createElement('div');
                    rDiv.className = 'comment-reply';
                    var rMeta = document.createElement('div');
                    rMeta.className = 'comment-meta';
                    var rAuth = document.createElement('span');
                    rAuth.className = 'comment-author';
                    rAuth.textContent = reply.author || 'Admin';
                    var rBadge = document.createElement('span');
                    rBadge.className = 'comment-reply-badge';
                    rBadge.textContent = i18n.replyBadge || 'Reply';
                    var rTime = document.createElement('time');
                    rTime.className = 'comment-date';
                    rTime.dateTime = reply.createdAt || '';
                    rTime.textContent = String(reply.createdAt || '').slice(0, 10);
                    rMeta.appendChild(rAuth);
                    rMeta.appendChild(rBadge);
                    rMeta.appendChild(rTime);
                    rDiv.appendChild(rMeta);
                    rDiv.appendChild(createCommentBody(reply.body));
                    repliesWrap.appendChild(rDiv);
                });
                article.appendChild(repliesWrap);
            }

            listEl.appendChild(article);
        });
    }

    function initComments(i18n) {
        var root = document.querySelector('[data-blog-comments]');
        if (!root) return;
        var apiBase = (root.getAttribute('data-api-base') || '/api').replace(/\/+$/, '');
        var slug = root.getAttribute('data-post-slug') || '';
        var form = root.querySelector('[data-comment-form]');
        var listEl = root.querySelector('[data-comments-list]');
        var countEl = root.querySelector('[data-comments-count]');
        var submitBtn = root.querySelector('[data-comment-submit]');
        var statusEl = root.querySelector('[data-comment-status]');
        if (!slug || !form || !listEl || !submitBtn || !statusEl) return;

        function setStatus(kind, msg) {
            statusEl.textContent = msg;
            statusEl.className = 'comment-status comment-status--' + kind;
            statusEl.hidden = !msg;
        }

        async function refreshComments() {
            var res = await fetch(apiBase + '/posts/' + encodeURIComponent(slug) + '/comments', {
                headers: { Accept: 'application/json' }
            });
            if (res.ok) {
                var data = await res.json();
                if (Array.isArray(data)) {
                    renderCommentsList(listEl, countEl, data, i18n);
                }
            }
        }

        async function postWithPow(payloadBase) {
            var chRes = await fetch(apiBase + '/comments/challenge?slug=' + encodeURIComponent(slug), {
                headers: { Accept: 'application/json' },
                cache: 'no-store'
            });
            if (!chRes.ok) {
                var chErr = await chRes.json().catch(function () { return {}; });
                throw new Error(chErr.statusMessage || i18n.errorGeneric || 'Failed');
            }
            var challenge = await chRes.json();
            var number = await solvePowChallenge(challenge);
            setStatus('info', i18n.submitting || 'Submitting...');
            var res = await fetch(apiBase + '/posts/' + encodeURIComponent(slug) + '/comments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({
                    author: payloadBase.author,
                    email: payloadBase.email,
                    url: payloadBase.url,
                    body: payloadBase.body,
                    subject: payloadBase.subject,
                    pow: {
                        algorithm: challenge.algorithm,
                        challenge: challenge.challenge,
                        salt: challenge.salt,
                        maxNumber: Number(challenge.maxNumber),
                        number: Number(number),
                        expiresAt: Number(challenge.expiresAt),
                        signature: challenge.signature
                    }
                })
            });
            var data = await res.json().catch(function () { return {}; });
            return { ok: res.ok, status: res.status, data: data };
        }

        form.addEventListener('submit', async function (ev) {
            ev.preventDefault();
            var fd = new FormData(form);
            var author = String(fd.get('author') || '').trim();
            var body = String(fd.get('body') || '').trim();
            if (!author || !body) {
                setStatus('error', i18n.errorRequired || 'Required');
                return;
            }
            var payloadBase = {
                author: author,
                email: String(fd.get('email') || '').trim(),
                url: String(fd.get('url') || '').trim(),
                body: body,
                subject: String(fd.get('subject') || '')
            };

            submitBtn.disabled = true;
            setStatus('info', i18n.verifying || 'Verifying...');
            try {
                var result = await postWithPow(payloadBase);
                if (!result.ok && result.data && result.data.data && result.data.data.code === 'POW_INVALID') {
                    setStatus('info', i18n.verifying || 'Verifying...');
                    result = await postWithPow(payloadBase);
                }
                if (!result.ok) {
                    setStatus('error', (result.data && (result.data.statusMessage || result.data.message)) || i18n.errorGeneric || 'Failed');
                    return;
                }
                var bodyField = form.querySelector('[name="body"]');
                if (bodyField) bodyField.value = '';
                setStatus('success', i18n.submitted || 'Submitted');
                await refreshComments();
            } catch (err) {
                setStatus('error', (err && err.message) ? err.message : (i18n.errorGeneric || 'Failed'));
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = i18n.submit || submitBtn.textContent;
            }
        });
    }

    document.addEventListener('DOMContentLoaded', function () {
        var commentsRoot = document.querySelector('[data-blog-comments]');
        var i18n = {};
        if (commentsRoot) {
            try {
                i18n = JSON.parse(commentsRoot.getAttribute('data-i18n') || '{}') || {};
            } catch (e) {
                i18n = {};
            }
        }
        renderMath();
        renderMermaid();
        initCitations();
        initLightbox(i18n.lightboxClose || 'Close image');
        initComments(i18n);
    });
})();

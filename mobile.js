document.addEventListener('click', function (event) {
  const target = event.target;
  if (!(target instanceof Element)) return;

  if (target.closest('.mobile-nav-item')) {
    document.querySelector('.mobile-more-menu').classList.remove('has-active-view');
    return;
  }

  const menu = target.closest('.mobile-more-menu');
  if (!menu) return;

  if (target.closest('[data-mobile-action="add-category"]')) {
    document.querySelector('.sidebar #addCategory').click();
    menu.open = false;
    return;
  }

  const viewLink = target.closest('.mobile-more-link[data-view]');
  if (viewLink) {
    menu.classList.toggle(
      'has-active-view',
      !['home', 'calendar', 'notes', 'tasks'].includes(viewLink.dataset.view)
    );
    menu.open = false;
    return;
  }

  if (target.closest('.mobile-more-link[data-action]')) {
    menu.open = false;
  }
});

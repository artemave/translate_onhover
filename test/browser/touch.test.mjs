import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert'
import { launchBrowser, openContentPage, giftTranslation, closeOpenPages } from './support/contentPage.mjs'

describe('translating a touch selection', () => {
  let browser

  before(async () => { browser = await launchBrowser() })
  after(async () => { await browser.close() })
  afterEach(closeOpenPages)

  async function translatedWords(content) {
    return (await content.sent('translate')).map(m => m.word)
  }

  // What a mobile browser does on a long press: the touch selects the word
  // under it and Chrome sends a single mousemove there, but no click.
  async function longPress(content, selector) {
    const { x, y } = await content.textPoint(selector, '', 1)
    const cdp = await content.context.newCDPSession(content.page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await content.select(selector)
    await content.page.mouse.move(x, y)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  }

  it('long-pressing a word translates it once', async () => {
    const content = await openContentPage(browser, 'text.html', { responses: { translate: giftTranslation } })
    await longPress(content, '#alpha')

    await content.waitForPopupText()
    await content.settle()
    assert.deepStrictEqual(await translatedWords(content), ['alpha'])
    assert.strictEqual((await content.sent('translate'))[0].selection, true)
    assert.strictEqual((await content.sent('trackEvent'))[0].event.params.action, 'select')
  })

  it('dragging the selection handles over a sentence translates the sentence', async () => {
    const content = await openContentPage(browser, 'text.html', { responses: { translate: giftTranslation } })
    await longPress(content, '#alpha')
    await content.waitForPopupText()

    await content.select('#alpha', '#gamma')

    await content.waitForSent('translate', 2)
    await content.waitForPopupText()
    assert.deepStrictEqual(await translatedWords(content), ['alpha', 'alpha beta gamma'])
  })

  it('waits for the selection handles to stop before translating', async () => {
    const content = await openContentPage(browser, 'text.html', {
      options: { delay: 300 },
      responses: { translate: giftTranslation },
    })
    await longPress(content, '#alpha')
    await content.select('#alpha', '#beta')
    await content.select('#alpha', '#gamma')

    await content.waitForPopupText()
    assert.deepStrictEqual(await translatedWords(content), ['alpha beta gamma'])
  })

  it('clearing the selection before the delay translates nothing', async () => {
    const content = await openContentPage(browser, 'text.html', {
      options: { delay: 300 },
      responses: { translate: giftTranslation },
    })
    await longPress(content, '#alpha')
    await content.page.evaluate(() => window.getSelection().removeAllRanges())
    await content.page.waitForTimeout(500)

    assert.deepStrictEqual(await translatedWords(content), [])
  })

  it('translates nothing with the selection_key_only option', async () => {
    const content = await openContentPage(browser, 'text.html', {
      options: { selection_key_only: 1 },
      responses: { translate: giftTranslation },
    })
    await longPress(content, '#alpha')
    await content.settle()

    assert.deepStrictEqual(await translatedWords(content), [])
  })

  it('translates nothing selected in an editable element', async () => {
    const content = await openContentPage(browser, 'text.html', { responses: { translate: giftTranslation } })
    await longPress(content, '#editable')
    await content.settle()

    assert.deepStrictEqual(await translatedWords(content), [])
  })

  describe('popup position', () => {
    const anchor = 10
    const handleHeight = 22

    async function longPressSentenceAt(content, top) {
      await content.page.$eval('#sentence', (el, top) => { el.style.marginTop = `${top}px` }, top)
      await longPress(content, '#alpha')
      await content.waitForPopupText()
      return content.page.evaluate(() => window.getSelection().getRangeAt(0).getBoundingClientRect().toJSON())
    }

    it('is below the selection handles, clear of the browser\'s selection menu above', async () => {
      const content = await openContentPage(browser, 'text.html', { responses: { translate: giftTranslation } })
      const selection = await longPressSentenceAt(content, 300)

      assert.strictEqual((await content.popupBox()).top, selection.bottom + handleHeight + anchor)
    })

    it('is above the selection when there is no room below', async () => {
      const content = await openContentPage(browser, 'text.html', { responses: { translate: giftTranslation } })
      const selection = await longPressSentenceAt(content, 620)
      const popup = await content.popupBox()

      assert.strictEqual(popup.top, selection.top - anchor - popup.outerHeight)
    })
  })

  it('a mouse selection is not translated until it is hovered', async () => {
    const content = await openContentPage(browser, 'text.html', { responses: { translate: giftTranslation } })
    await content.page.mouse.click(5, 5)
    await content.select('#alpha', '#gamma')
    await content.settle()

    assert.deepStrictEqual(await translatedWords(content), [])
  })
})

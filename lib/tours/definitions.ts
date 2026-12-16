import { MORE_TOURS } from './more-definitions'

/**
 * All in-app walkthrough text lives here, so wording can change without
 * touching the screens.
 *
 * A step points at an element that carries `data-tour="<target>"`. When that
 * element is not on screen for this person (their role can't see it, the tab
 * is not open, there is no data yet) the step is skipped, so the same tour
 * fits every role without any setup. Steps with no target show in the middle
 * of the screen.
 *
 * Changing a screen later: add steps with `since: <new version>` and bump the
 * tour's `version`. People who already saw the tour then get only the new
 * steps (tagged ใหม่) once; the "?" button still replays everything.
 */
export type TourStep = {
  /** An element with data-tour="<target>". */
  target?: string
  /** Or: a button, link, tab, label or heading whose visible text contains this. */
  text?: string
  /** Or: any CSS selector. */
  selector?: string
  title: string
  body: string
  /** Only for these roles (admin, pm, foreman, accountant, ...). */
  roles?: string[]
  /** Tour version that added this step (default 1). */
  since?: number
}

export type TourDef = {
  id: string
  title: string
  version: number
  /** Starts on pages whose address matches (e.g. "^/dashboard/stock$"). */
  path?: string
  /** Starts when a popup whose title matches opens; its steps look inside that popup. */
  dialog?: string
  /** A useTour screen that lives inside a popup, so it may start while one is open. */
  inPopup?: boolean
  steps: TourStep[]
}

/** Where a step points, for the engine. */
export function hasAnchor(s: TourStep) {
  return Boolean(s.target || s.text || s.selector)
}

const OFFICE = ['admin', 'pm']

const BASE_TOURS: Record<string, TourDef> = {
  menu: {
    id: 'menu',
    title: 'เมนูใหม่',
    version: 1,
    steps: [
      {
        title: 'ระบบก่อสร้างจัดใหม่',
        body: 'งานของโครงการ แปลง กลุ่ม และช่าง ถูกรวมไว้ในหน้าเดียวกันแล้ว ขอพาดูจุดสำคัญสั้น ๆ (กดข้ามได้ตลอด)',
      },
      {
        target: 'nav-section:ก่อสร้าง',
        title: 'เมนูก่อสร้างจัดใหม่',
        body: 'เหลือเมนูไม่กี่อัน หน้าเดิมเช่น คุม BOQ & ต้นทุน, ยอดคงเหลือผู้รับเหมา, รายงาน DC, สมุดบัญชีค่าแรง ย้ายเข้าหน้าใหม่แล้ว ลิงก์หรือบุ๊กมาร์กเดิมยังเปิดได้ ระบบจะพาไปที่ใหม่ให้',
        roles: OFFICE,
      },
      {
        target: 'nav-section:ก่อสร้าง',
        title: 'เมนูก่อสร้าง',
        body: 'แผนงาน ตรวจหน้างาน และแบบบ้าน & BOQ อยู่ที่นี่เหมือนเดิม',
        roles: ['foreman'],
      },
      {
        target: 'nav:/dashboard/board',
        title: 'เริ่มที่ภาพรวมโครงการ',
        body: 'ทุกแปลงของโครงการในตารางเดียว กดแปลงเพื่อเปิดรายละเอียด กดหัวกลุ่มเพื่อดูทั้งกลุ่ม แทนหน้าคุม BOQ & ต้นทุนเดิม',
      },
      {
        target: 'nav:/dashboard/billing',
        title: 'ใบเบิกช่างอยู่ที่เดียว',
        body: 'แยกแท็บ รอตรวจ / รอจ่าย / จ่ายแล้ว หน้ารอบจ่ายผู้รับเหมาเดิมรวมอยู่ในนี้แล้ว',
      },
      {
        target: 'nav:/dashboard/contractors',
        title: 'หน้าผู้รับเหมา',
        body: 'กดชื่อช่างเพื่อดูงานที่ถือ ใบเบิก การจ่ายเงิน และเงินประกันของช่างคนนั้นในหน้าเดียว',
      },
      {
        target: 'tour-help',
        title: 'ดูคำแนะนำอีกครั้ง',
        body: 'กดปุ่ม ? ตรงนี้ เพื่อเปิดคำแนะนำของหน้าที่เปิดอยู่ได้ทุกเมื่อ',
      },
    ],
  },

  board: {
    id: 'board',
    title: 'ภาพรวมโครงการ',
    version: 1,
    steps: [
      { target: 'board-tiles', title: 'ตัวเลขรวมของโครงการ', body: 'ค่าแรงตามสัญญา จ่ายแล้ว เหลือจ่าย และงานเพิ่ม (DC) กดการ์ดใบเบิกเพื่อไปที่ใบที่รอตรวจหรือรอจ่าย' },
      { target: 'board-attention', title: 'ต้องดู', body: 'เรื่องที่ควรดูก่อน เช่น จ่ายครบแต่งานยังไม่เสร็จ วัสดุเกิน BOQ งานยังไม่มีช่าง กดเพื่อไปที่จุดนั้นเลย ทั้งหมดเป็นคำเตือน ไม่ล็อกอะไร' },
      { target: 'board-search', title: 'ค้นหาเร็ว', body: 'พิมพ์เลขแปลง ชื่อกลุ่ม หรือชื่อช่าง แล้วกดผลลัพธ์เพื่อไปที่นั่นทันที' },
      { target: 'board-sort', title: 'เรียงลำดับ', body: 'เรียงตามเลขแปลง ต้องดูก่อน หรือ % ที่จ่ายแล้ว' },
      { target: 'board-group', title: 'แปลงจัดตามกลุ่ม', body: 'กดชื่อกลุ่มเพื่อเปิดหน้ากลุ่ม ดูงานทุกแปลงในกลุ่มเป็นตารางเดียว' },
      { target: 'board-row', title: 'กดแถวเพื่อดูแปลง', body: 'รายละเอียดแปลงเปิดเป็นหน้าต่างบนหน้านี้ ปิดแล้วอยู่ที่เดิม แถบสีคืองานที่ทำได้ เส้นดำคือ % ที่จ่ายแล้ว ถ้าเส้นดำเลยแถบ แปลว่าจ่ายนำหน้างาน' },
      { target: 'board-tab-boq', title: 'วัสดุทั้งโครงการ', body: 'แท็บวัสดุ BOQ เทียบวัสดุที่สั่งและส่งถึงแปลงกับ BOQ ทั้งโครงการ รวมของที่ยังไม่ระบุแปลง' },
    ],
  },

  plot: {
    id: 'plot',
    title: 'หน้าแปลง',
    version: 1,
    steps: [
      { target: 'plot-alert', title: 'แถบแดงเตือน', body: 'ขึ้นเมื่อมีงานที่จ่ายครบแล้วแต่สถานะยังไม่เสร็จ กดชื่องานเพื่อแก้ เป็นแค่คำเตือน ไม่ล็อกอะไร' },
      { target: 'plot-tabs', title: 'งานก่อสร้างแยกแท็บ', body: 'งานและช่าง · ใบเบิก · งานเพิ่ม (DC) · วัสดุ BOQ · ต้นทุน แท็บเดิม (ภาพรวม การขาย ประวัติ) ยังอยู่ครบ' },
      { target: 'plot-add', title: 'ทำงานได้จากหน้านี้', body: 'ปุ่ม + เบิกงวด, + งานเพิ่ม (DC), + ขอซื้อวัสดุ เปิดเป็นหน้าต่างบนหน้านี้ แปลงถูกเลือกไว้ให้แล้ว ปิดแล้วยังอยู่หน้าเดิม' },
      { target: 'plot-job', title: 'กดชื่องานเพื่อดูรายละเอียด', body: 'เห็นประวัติใบเบิกของงานนี้ แก้ช่าง ราคา และสถานะ และใส่ช่างเดียวกันให้แปลงอื่นในกลุ่มที่ยังไม่มีช่างได้ในครั้งเดียว' },
      { target: 'plot-nav', title: 'แปลงถัดไปในกลุ่ม', body: 'กด ‹ › เพื่อไปแปลงก่อนหน้าหรือถัดไปในกลุ่มเดียวกัน ไม่ต้องกลับไปหน้ารวม' },
      { target: 'plot-back', title: 'กลับไปหน้ารวม', body: 'ปุ่มกลับพาไปหน้าที่มา ตัวกรองและคำค้นเดิมยังอยู่' },
    ],
  },

  group: {
    id: 'group',
    title: 'หน้ากลุ่ม',
    version: 1,
    steps: [
      { target: 'group-scope', title: 'ทั้งกลุ่มหรือทีละแปลง', body: 'กด "ทั้งกลุ่ม" หรือเลขแปลง ตารางทุกแท็บจะเปลี่ยนไปดูทั้งกลุ่มหรือแปลงเดียว' },
      { target: 'group-tabs', title: 'แท็บเหมือนหน้าแปลง', body: 'ใบเบิก งานเพิ่ม (DC) วัสดุ BOQ ต้นทุน ใช้แบบเดียวกับหน้าแปลง แต่รวมทั้งกลุ่ม' },
      { target: 'group-tab-jobs', title: 'ตารางงาน × แปลง', body: 'แท็บงานและช่างแสดงทุกงานของทุกแปลง ✓ เสร็จ · ◐ กำลังทำ · จุด = ยังไม่เริ่ม · ! สีแดง = จ่ายแล้วแต่ยังไม่เสร็จ งานชื่อเดียวกันรวมเป็นแถวเดียว กดช่องเพื่อแก้' },
    ],
  },

  contractor: {
    id: 'contractor',
    title: 'หน้าผู้รับเหมา',
    version: 1,
    steps: [
      { target: 'contractor-tiles', title: 'ตัวเลขของช่างคนนี้', body: 'มูลค่างานที่ถือ จ่ายแล้ว เหลือ ใบเบิกรอตรวจ/รอจ่าย และงานเพิ่ม (DC)' },
      { target: 'contractor-tab-jobs', title: 'งานที่ถือ', body: 'งานของช่างแยกตามแปลง ว่ามูลค่าเท่าไร เบิกไปแล้ว เหลือเท่าไร แทนหน้ายอดคงเหลือผู้รับเหมาและสมุดบัญชีค่าแรงเดิม' },
      { target: 'contractor-tab-pay', title: 'การจ่ายเงิน & ประกัน', body: 'ประวัติการจ่ายและเงินประกันที่หักไว้ รวมอยู่ในแท็บนี้ ไม่ต้องเปิดหน้าต่างแยก' },
      { target: 'contractor-pay', title: 'จ่ายเงิน', body: 'กดเพื่อเปิดหน้าต่างบันทึกจ่ายของช่างคนนี้' },
    ],
  },

  bills: {
    id: 'bills',
    title: 'ใบเบิกช่าง',
    version: 1,
    steps: [
      { target: 'bills-tabs', title: 'ตามสถานะ', body: 'ใบเบิกเดินตามลำดับ รอตรวจ → รอจ่าย → จ่ายแล้ว ใบที่ส่งกลับไปแก้อยู่ในแท็บส่งกลับ' },
      { target: 'bills-kind', title: 'งานหลัก / งานเพิ่ม (DC)', body: 'กรองเฉพาะงานหลักหรือ DC ใบสองแบบยังแยกกันเหมือนเดิม' },
      { target: 'bills-filters', title: 'กรอง', body: 'เลือกเดือน โครงการ หรือผู้รับเหมา กดหัวตารางเพื่อเรียงตามวันที่สร้างหรือยอดเงิน' },
      { target: 'bills-row', title: 'กดใบเพื่อตรวจ', body: 'หน้าต่างตรวจแบ่งสองฝั่ง ซ้ายคือรายการ หัก ณ ที่จ่าย และประกัน ขวาคือมูลค่างาน เบิกไปแล้ว เหลือ และ % ตามแผนของแต่ละงาน', roles: OFFICE },
      { target: 'bills-row', title: 'กดใบเพื่อดูรายละเอียด', body: 'ดูรายการ หัก ณ ที่จ่าย และประกันของใบนี้', roles: ['accountant'] },
      { target: 'bills-tab-pay', title: 'จ่ายหลายใบพร้อมกัน', body: 'ในแท็บรอจ่าย ใบจัดกลุ่มตามช่าง ติ๊กหลายใบแล้วกดบันทึกจ่ายครั้งเดียว ใบสรุปสำหรับบัญชียังพิมพ์ได้เหมือนเดิม' },
    ],
  },

  'pr-detail': {
    id: 'pr-detail',
    title: 'คำขอซื้อ (PR)',
    inPopup: true,
    version: 1,
    steps: [
      { target: 'pr-hidden', title: 'รายการที่สั่งแล้วถูกซ่อน', body: 'ระหว่างที่ยังมีรายการรอสั่ง รายการที่ออก PO แล้วจะถูกซ่อนไว้ กดตรงนี้เพื่อดูครบทุกรายการ' },
      { target: 'pr-settle', title: 'ตัดรายการออก', body: 'ใช้เมื่อไม่ซื้อแล้วหรือซื้อเงินสด ทำทีละรายการ หน้าต่างจะบอกว่าขอไว้เท่าไร อยู่ใน PO ไหน และยังไม่สั่งเท่าไร' },
      { target: 'pr-undo', title: 'ปิดผิดย้อนได้', body: 'กดย้อนกลับที่รายการนั้น หรือย้อนกลับทั้งใบ ได้จนกว่าจะรับของเข้า' },
    ],
  },

  'po-list': {
    id: 'po-list',
    title: 'ใบสั่งซื้อ (PO)',
    version: 1,
    steps: [
      { target: 'po-create', title: 'สร้าง PO ในหน้าต่าง', body: 'สร้างใบสั่งซื้อในหน้าต่างบนหน้านี้ ดึงจากคำขอซื้อได้ทุกโครงการ ถ้าคนละโครงการจะมีคำเตือนแต่ไม่ห้าม' },
      { target: 'po-open', title: 'เปิด PO เดิม', body: 'กดเลข PO เพื่อเปิดและแก้ในหน้าต่าง ปิดแล้วยังอยู่หน้ารายการเดิม ตัวกรองไม่หาย' },
    ],
  },

  'material-shop': {
    id: 'material-shop',
    title: 'หน้าต่างเลือกวัสดุ',
    inPopup: true,
    version: 1,
    steps: [
      { target: 'shop-search', title: 'ค้นหาแบบไม่ต้องเป๊ะ', body: 'พิมพ์คำไหนก่อนก็ได้ ไม่ใส่วรรณยุกต์ พิมพ์ผิดนิดหน่อย หรือลืมเปลี่ยนภาษา (mikp = ทราย) ก็ยังหาเจอ' },
      { target: 'shop-boq', title: 'เฉพาะ BOQ', body: 'เปิดไว้ = เห็นเฉพาะวัสดุใน BOQ ของแปลงที่เลือก พร้อมจำนวนที่ BOQ ยังเหลือ' },
      { target: 'shop-cats', title: 'หมวดวัสดุ', body: 'เลือกหมวดเพื่อดูเฉพาะวัสดุในหมวดนั้น' },
      { target: 'shop-popular', title: 'ขอบ่อย', body: 'วัสดุที่ขอบ่อยมีป้ายนี้ และขึ้นให้ก่อนตอนยังไม่ได้พิมพ์ค้นหา' },
    ],
  },
}


export const TOURS: Record<string, TourDef> = { ...BASE_TOURS, ...MORE_TOURS }

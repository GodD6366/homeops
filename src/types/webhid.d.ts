interface HIDInputReportEvent extends Event {
  readonly data: DataView;
  readonly device: HIDDevice;
  readonly reportId: number;
}

interface HIDDevice extends EventTarget {
  readonly collections: HIDCollectionInfo[];
  readonly opened: boolean;
  readonly productId: number;
  readonly productName?: string;
  readonly serialNumber?: string;
  readonly vendorId: number;
  close(): Promise<void>;
  open(): Promise<void>;
  sendReport(reportId: number, data: BufferSource): Promise<void>;
  addEventListener(type: 'inputreport', listener: (event: HIDInputReportEvent) => void): void;
  removeEventListener(type: 'inputreport', listener: (event: HIDInputReportEvent) => void): void;
}

interface HIDCollectionInfo {
  readonly children: HIDCollectionInfo[];
  readonly usage: number;
  readonly usagePage: number;
}

interface HIDDeviceFilter {
  productId?: number;
  usage?: number;
  usagePage?: number;
  vendorId?: number;
}

interface HID {
  getDevices(): Promise<HIDDevice[]>;
  requestDevice(options: { filters: HIDDeviceFilter[] }): Promise<HIDDevice[]>;
}

interface Navigator {
  hid: HID;
}

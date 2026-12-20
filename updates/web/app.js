// ===== 内联 QR 编码器（Kazuhiko Arase, MIT）=====
const __qrmod = {};
__qrmod['QRErrorCorrectLevel'] = (function(){ const module={exports:{}}; const exports=module.exports;
module.exports = {
	L : 1,
	M : 0,
	Q : 3,
	H : 2
};


return module.exports; })();
__qrmod['QRMode'] = (function(){ const module={exports:{}}; const exports=module.exports;
module.exports = {
    MODE_NUMBER :       1 << 0,
    MODE_ALPHA_NUM :    1 << 1,
    MODE_8BIT_BYTE :    1 << 2,
    MODE_KANJI :        1 << 3
};

return module.exports; })();
__qrmod['QRMath'] = (function(){ const module={exports:{}}; const exports=module.exports;
var QRMath = {

	glog : function(n) {
	
		if (n < 1) {
			throw new Error("glog(" + n + ")");
		}
		
		return QRMath.LOG_TABLE[n];
	},
	
	gexp : function(n) {
	
		while (n < 0) {
			n += 255;
		}
	
		while (n >= 256) {
			n -= 255;
		}
	
		return QRMath.EXP_TABLE[n];
	},
	
	EXP_TABLE : new Array(256),
	
	LOG_TABLE : new Array(256)

};
	
for (var i = 0; i < 8; i++) {
	QRMath.EXP_TABLE[i] = 1 << i;
}
for (var i = 8; i < 256; i++) {
	QRMath.EXP_TABLE[i] = QRMath.EXP_TABLE[i - 4]
		^ QRMath.EXP_TABLE[i - 5]
		^ QRMath.EXP_TABLE[i - 6]
		^ QRMath.EXP_TABLE[i - 8];
}
for (var i = 0; i < 255; i++) {
	QRMath.LOG_TABLE[QRMath.EXP_TABLE[i] ] = i;
}

module.exports = QRMath;

return module.exports; })();
__qrmod['QRMaskPattern'] = (function(){ const module={exports:{}}; const exports=module.exports;
module.exports = {
	PATTERN000 : 0,
	PATTERN001 : 1,
	PATTERN010 : 2,
	PATTERN011 : 3,
	PATTERN100 : 4,
	PATTERN101 : 5,
	PATTERN110 : 6,
	PATTERN111 : 7
};

return module.exports; })();
__qrmod['QRPolynomial'] = (function(){ const module={exports:{}}; const exports=module.exports;
var QRMath = __qrmod['QRMath'];

function QRPolynomial(num, shift) {
	if (num.length === undefined) {
		throw new Error(num.length + "/" + shift);
	}

	var offset = 0;

	while (offset < num.length && num[offset] === 0) {
		offset++;
	}

	this.num = new Array(num.length - offset + shift);
	for (var i = 0; i < num.length - offset; i++) {
		this.num[i] = num[i + offset];
	}
}

QRPolynomial.prototype = {

	get : function(index) {
		return this.num[index];
	},
	
	getLength : function() {
		return this.num.length;
	},
	
	multiply : function(e) {
	
		var num = new Array(this.getLength() + e.getLength() - 1);
	
		for (var i = 0; i < this.getLength(); i++) {
			for (var j = 0; j < e.getLength(); j++) {
				num[i + j] ^= QRMath.gexp(QRMath.glog(this.get(i) ) + QRMath.glog(e.get(j) ) );
			}
		}
	
		return new QRPolynomial(num, 0);
	},
	
	mod : function(e) {
	
		if (this.getLength() - e.getLength() < 0) {
			return this;
		}
	
		var ratio = QRMath.glog(this.get(0) ) - QRMath.glog(e.get(0) );
	
		var num = new Array(this.getLength() );
		
		for (var i = 0; i < this.getLength(); i++) {
			num[i] = this.get(i);
		}
		
		for (var x = 0; x < e.getLength(); x++) {
			num[x] ^= QRMath.gexp(QRMath.glog(e.get(x) ) + ratio);
		}
	
		// recursive call
		return new QRPolynomial(num, 0).mod(e);
	}
};

module.exports = QRPolynomial;

return module.exports; })();
__qrmod['QRBitBuffer'] = (function(){ const module={exports:{}}; const exports=module.exports;
function QRBitBuffer() {
	this.buffer = [];
	this.length = 0;
}

QRBitBuffer.prototype = {

	get : function(index) {
		var bufIndex = Math.floor(index / 8);
		return ( (this.buffer[bufIndex] >>> (7 - index % 8) ) & 1) == 1;
	},
	
	put : function(num, length) {
		for (var i = 0; i < length; i++) {
			this.putBit( ( (num >>> (length - i - 1) ) & 1) == 1);
		}
	},
	
	getLengthInBits : function() {
		return this.length;
	},
	
	putBit : function(bit) {
	
		var bufIndex = Math.floor(this.length / 8);
		if (this.buffer.length <= bufIndex) {
			this.buffer.push(0);
		}
	
		if (bit) {
			this.buffer[bufIndex] |= (0x80 >>> (this.length % 8) );
		}
	
		this.length++;
	}
};

module.exports = QRBitBuffer;

return module.exports; })();
__qrmod['QR8bitByte'] = (function(){ const module={exports:{}}; const exports=module.exports;
var QRMode = __qrmod['QRMode'];

function QR8bitByte(data) {
	this.mode = QRMode.MODE_8BIT_BYTE;
	this.data = data;
}

QR8bitByte.prototype = {

	getLength : function() {
		return this.data.length;
	},
	
	write : function(buffer) {
		for (var i = 0; i < this.data.length; i++) {
			// not JIS ...
			buffer.put(this.data.charCodeAt(i), 8);
		}
	}
};

module.exports = QR8bitByte;

return module.exports; })();
__qrmod['QRRSBlock'] = (function(){ const module={exports:{}}; const exports=module.exports;
var QRErrorCorrectLevel = __qrmod['QRErrorCorrectLevel'];

function QRRSBlock(totalCount, dataCount) {
	this.totalCount = totalCount;
	this.dataCount  = dataCount;
}

QRRSBlock.RS_BLOCK_TABLE = [

	// L
	// M
	// Q
	// H

	// 1
	[1, 26, 19],
	[1, 26, 16],
	[1, 26, 13],
	[1, 26, 9],
	
	// 2
	[1, 44, 34],
	[1, 44, 28],
	[1, 44, 22],
	[1, 44, 16],

	// 3
	[1, 70, 55],
	[1, 70, 44],
	[2, 35, 17],
	[2, 35, 13],

	// 4		
	[1, 100, 80],
	[2, 50, 32],
	[2, 50, 24],
	[4, 25, 9],
	
	// 5
	[1, 134, 108],
	[2, 67, 43],
	[2, 33, 15, 2, 34, 16],
	[2, 33, 11, 2, 34, 12],
	
	// 6
	[2, 86, 68],
	[4, 43, 27],
	[4, 43, 19],
	[4, 43, 15],
	
	// 7		
	[2, 98, 78],
	[4, 49, 31],
	[2, 32, 14, 4, 33, 15],
	[4, 39, 13, 1, 40, 14],
	
	// 8
	[2, 121, 97],
	[2, 60, 38, 2, 61, 39],
	[4, 40, 18, 2, 41, 19],
	[4, 40, 14, 2, 41, 15],
	
	// 9
	[2, 146, 116],
	[3, 58, 36, 2, 59, 37],
	[4, 36, 16, 4, 37, 17],
	[4, 36, 12, 4, 37, 13],
	
	// 10		
	[2, 86, 68, 2, 87, 69],
	[4, 69, 43, 1, 70, 44],
	[6, 43, 19, 2, 44, 20],
	[6, 43, 15, 2, 44, 16],

	// 11
	[4, 101, 81],
	[1, 80, 50, 4, 81, 51],
	[4, 50, 22, 4, 51, 23],
	[3, 36, 12, 8, 37, 13],

	// 12
	[2, 116, 92, 2, 117, 93],
	[6, 58, 36, 2, 59, 37],
	[4, 46, 20, 6, 47, 21],
	[7, 42, 14, 4, 43, 15],

	// 13
	[4, 133, 107],
	[8, 59, 37, 1, 60, 38],
	[8, 44, 20, 4, 45, 21],
	[12, 33, 11, 4, 34, 12],

	// 14
	[3, 145, 115, 1, 146, 116],
	[4, 64, 40, 5, 65, 41],
	[11, 36, 16, 5, 37, 17],
	[11, 36, 12, 5, 37, 13],

	// 15
	[5, 109, 87, 1, 110, 88],
	[5, 65, 41, 5, 66, 42],
	[5, 54, 24, 7, 55, 25],
	[11, 36, 12],

	// 16
	[5, 122, 98, 1, 123, 99],
	[7, 73, 45, 3, 74, 46],
	[15, 43, 19, 2, 44, 20],
	[3, 45, 15, 13, 46, 16],

	// 17
	[1, 135, 107, 5, 136, 108],
	[10, 74, 46, 1, 75, 47],
	[1, 50, 22, 15, 51, 23],
	[2, 42, 14, 17, 43, 15],

	// 18
	[5, 150, 120, 1, 151, 121],
	[9, 69, 43, 4, 70, 44],
	[17, 50, 22, 1, 51, 23],
	[2, 42, 14, 19, 43, 15],

	// 19
	[3, 141, 113, 4, 142, 114],
	[3, 70, 44, 11, 71, 45],
	[17, 47, 21, 4, 48, 22],
	[9, 39, 13, 16, 40, 14],

	// 20
	[3, 135, 107, 5, 136, 108],
	[3, 67, 41, 13, 68, 42],
	[15, 54, 24, 5, 55, 25],
	[15, 43, 15, 10, 44, 16],

	// 21
	[4, 144, 116, 4, 145, 117],
	[17, 68, 42],
	[17, 50, 22, 6, 51, 23],
	[19, 46, 16, 6, 47, 17],

	// 22
	[2, 139, 111, 7, 140, 112],
	[17, 74, 46],
	[7, 54, 24, 16, 55, 25],
	[34, 37, 13],

	// 23
	[4, 151, 121, 5, 152, 122],
	[4, 75, 47, 14, 76, 48],
	[11, 54, 24, 14, 55, 25],
	[16, 45, 15, 14, 46, 16],

	// 24
	[6, 147, 117, 4, 148, 118],
	[6, 73, 45, 14, 74, 46],
	[11, 54, 24, 16, 55, 25],
	[30, 46, 16, 2, 47, 17],

	// 25
	[8, 132, 106, 4, 133, 107],
	[8, 75, 47, 13, 76, 48],
	[7, 54, 24, 22, 55, 25],
	[22, 45, 15, 13, 46, 16],

	// 26
	[10, 142, 114, 2, 143, 115],
	[19, 74, 46, 4, 75, 47],
	[28, 50, 22, 6, 51, 23],
	[33, 46, 16, 4, 47, 17],

	// 27
	[8, 152, 122, 4, 153, 123],
	[22, 73, 45, 3, 74, 46],
	[8, 53, 23, 26, 54, 24],
	[12, 45, 15, 28, 46, 16],

	// 28
	[3, 147, 117, 10, 148, 118],
	[3, 73, 45, 23, 74, 46],
	[4, 54, 24, 31, 55, 25],
	[11, 45, 15, 31, 46, 16],

	// 29
	[7, 146, 116, 7, 147, 117],
	[21, 73, 45, 7, 74, 46],
	[1, 53, 23, 37, 54, 24],
	[19, 45, 15, 26, 46, 16],

	// 30
	[5, 145, 115, 10, 146, 116],
	[19, 75, 47, 10, 76, 48],
	[15, 54, 24, 25, 55, 25],
	[23, 45, 15, 25, 46, 16],

	// 31
	[13, 145, 115, 3, 146, 116],
	[2, 74, 46, 29, 75, 47],
	[42, 54, 24, 1, 55, 25],
	[23, 45, 15, 28, 46, 16],

	// 32
	[17, 145, 115],
	[10, 74, 46, 23, 75, 47],
	[10, 54, 24, 35, 55, 25],
	[19, 45, 15, 35, 46, 16],

	// 33
	[17, 145, 115, 1, 146, 116],
	[14, 74, 46, 21, 75, 47],
	[29, 54, 24, 19, 55, 25],
	[11, 45, 15, 46, 46, 16],

	// 34
	[13, 145, 115, 6, 146, 116],
	[14, 74, 46, 23, 75, 47],
	[44, 54, 24, 7, 55, 25],
	[59, 46, 16, 1, 47, 17],

	// 35
	[12, 151, 121, 7, 152, 122],
	[12, 75, 47, 26, 76, 48],
	[39, 54, 24, 14, 55, 25],
	[22, 45, 15, 41, 46, 16],

	// 36
	[6, 151, 121, 14, 152, 122],
	[6, 75, 47, 34, 76, 48],
	[46, 54, 24, 10, 55, 25],
	[2, 45, 15, 64, 46, 16],

	// 37
	[17, 152, 122, 4, 153, 123],
	[29, 74, 46, 14, 75, 47],
	[49, 54, 24, 10, 55, 25],
	[24, 45, 15, 46, 46, 16],

	// 38
	[4, 152, 122, 18, 153, 123],
	[13, 74, 46, 32, 75, 47],
	[48, 54, 24, 14, 55, 25],
	[42, 45, 15, 32, 46, 16],

	// 39
	[20, 147, 117, 4, 148, 118],
	[40, 75, 47, 7, 76, 48],
	[43, 54, 24, 22, 55, 25],
	[10, 45, 15, 67, 46, 16],

	// 40
	[19, 148, 118, 6, 149, 119],
	[18, 75, 47, 31, 76, 48],
	[34, 54, 24, 34, 55, 25],
	[20, 45, 15, 61, 46, 16]
];

QRRSBlock.getRSBlocks = function(typeNumber, errorCorrectLevel) {
	
	var rsBlock = QRRSBlock.getRsBlockTable(typeNumber, errorCorrectLevel);
	
	if (rsBlock === undefined) {
		throw new Error("bad rs block @ typeNumber:" + typeNumber + "/errorCorrectLevel:" + errorCorrectLevel);
	}

	var length = rsBlock.length / 3;
	
	var list = [];
	
	for (var i = 0; i < length; i++) {

		var count = rsBlock[i * 3 + 0];
		var totalCount = rsBlock[i * 3 + 1];
		var dataCount  = rsBlock[i * 3 + 2];

		for (var j = 0; j < count; j++) {
			list.push(new QRRSBlock(totalCount, dataCount) );	
		}
	}
	
	return list;
};

QRRSBlock.getRsBlockTable = function(typeNumber, errorCorrectLevel) {

	switch(errorCorrectLevel) {
	case QRErrorCorrectLevel.L :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
	case QRErrorCorrectLevel.M :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
	case QRErrorCorrectLevel.Q :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
	case QRErrorCorrectLevel.H :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
	default :
		return undefined;
	}
};

module.exports = QRRSBlock;

return module.exports; })();
__qrmod['QRUtil'] = (function(){ const module={exports:{}}; const exports=module.exports;
var QRMode = __qrmod['QRMode'];
var QRPolynomial = __qrmod['QRPolynomial'];
var QRMath = __qrmod['QRMath'];
var QRMaskPattern = __qrmod['QRMaskPattern'];

var QRUtil = {

    PATTERN_POSITION_TABLE : [
        [],
        [6, 18],
        [6, 22],
        [6, 26],
        [6, 30],
        [6, 34],
        [6, 22, 38],
        [6, 24, 42],
        [6, 26, 46],
        [6, 28, 50],
        [6, 30, 54],        
        [6, 32, 58],
        [6, 34, 62],
        [6, 26, 46, 66],
        [6, 26, 48, 70],
        [6, 26, 50, 74],
        [6, 30, 54, 78],
        [6, 30, 56, 82],
        [6, 30, 58, 86],
        [6, 34, 62, 90],
        [6, 28, 50, 72, 94],
        [6, 26, 50, 74, 98],
        [6, 30, 54, 78, 102],
        [6, 28, 54, 80, 106],
        [6, 32, 58, 84, 110],
        [6, 30, 58, 86, 114],
        [6, 34, 62, 90, 118],
        [6, 26, 50, 74, 98, 122],
        [6, 30, 54, 78, 102, 126],
        [6, 26, 52, 78, 104, 130],
        [6, 30, 56, 82, 108, 134],
        [6, 34, 60, 86, 112, 138],
        [6, 30, 58, 86, 114, 142],
        [6, 34, 62, 90, 118, 146],
        [6, 30, 54, 78, 102, 126, 150],
        [6, 24, 50, 76, 102, 128, 154],
        [6, 28, 54, 80, 106, 132, 158],
        [6, 32, 58, 84, 110, 136, 162],
        [6, 26, 54, 82, 110, 138, 166],
        [6, 30, 58, 86, 114, 142, 170]
    ],

    G15 : (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0),
    G18 : (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0),
    G15_MASK : (1 << 14) | (1 << 12) | (1 << 10)    | (1 << 4) | (1 << 1),

    getBCHTypeInfo : function(data) {
        var d = data << 10;
        while (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G15) >= 0) {
            d ^= (QRUtil.G15 << (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G15) ) );    
        }
        return ( (data << 10) | d) ^ QRUtil.G15_MASK;
    },

    getBCHTypeNumber : function(data) {
        var d = data << 12;
        while (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G18) >= 0) {
            d ^= (QRUtil.G18 << (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G18) ) );    
        }
        return (data << 12) | d;
    },

    getBCHDigit : function(data) {

        var digit = 0;

        while (data !== 0) {
            digit++;
            data >>>= 1;
        }

        return digit;
    },

    getPatternPosition : function(typeNumber) {
        return QRUtil.PATTERN_POSITION_TABLE[typeNumber - 1];
    },

    getMask : function(maskPattern, i, j) {
        
        switch (maskPattern) {
            
        case QRMaskPattern.PATTERN000 : return (i + j) % 2 === 0;
        case QRMaskPattern.PATTERN001 : return i % 2 === 0;
        case QRMaskPattern.PATTERN010 : return j % 3 === 0;
        case QRMaskPattern.PATTERN011 : return (i + j) % 3 === 0;
        case QRMaskPattern.PATTERN100 : return (Math.floor(i / 2) + Math.floor(j / 3) ) % 2 === 0;
        case QRMaskPattern.PATTERN101 : return (i * j) % 2 + (i * j) % 3 === 0;
        case QRMaskPattern.PATTERN110 : return ( (i * j) % 2 + (i * j) % 3) % 2 === 0;
        case QRMaskPattern.PATTERN111 : return ( (i * j) % 3 + (i + j) % 2) % 2 === 0;

        default :
            throw new Error("bad maskPattern:" + maskPattern);
        }
    },

    getErrorCorrectPolynomial : function(errorCorrectLength) {

        var a = new QRPolynomial([1], 0);

        for (var i = 0; i < errorCorrectLength; i++) {
            a = a.multiply(new QRPolynomial([1, QRMath.gexp(i)], 0) );
        }

        return a;
    },

    getLengthInBits : function(mode, type) {

        if (1 <= type && type < 10) {

            // 1 - 9

            switch(mode) {
            case QRMode.MODE_NUMBER     : return 10;
            case QRMode.MODE_ALPHA_NUM  : return 9;
            case QRMode.MODE_8BIT_BYTE  : return 8;
            case QRMode.MODE_KANJI      : return 8;
            default :
                throw new Error("mode:" + mode);
            }

        } else if (type < 27) {

            // 10 - 26

            switch(mode) {
            case QRMode.MODE_NUMBER     : return 12;
            case QRMode.MODE_ALPHA_NUM  : return 11;
            case QRMode.MODE_8BIT_BYTE  : return 16;
            case QRMode.MODE_KANJI      : return 10;
            default :
                throw new Error("mode:" + mode);
            }

        } else if (type < 41) {

            // 27 - 40

            switch(mode) {
            case QRMode.MODE_NUMBER     : return 14;
            case QRMode.MODE_ALPHA_NUM  : return 13;
            case QRMode.MODE_8BIT_BYTE  : return 16;
            case QRMode.MODE_KANJI      : return 12;
            default :
                throw new Error("mode:" + mode);
            }

        } else {
            throw new Error("type:" + type);
        }
    },

    getLostPoint : function(qrCode) {
        
        var moduleCount = qrCode.getModuleCount();
        var lostPoint = 0;
        var row = 0; 
        var col = 0;

        
        // LEVEL1
        
        for (row = 0; row < moduleCount; row++) {

            for (col = 0; col < moduleCount; col++) {

                var sameCount = 0;
                var dark = qrCode.isDark(row, col);

                for (var r = -1; r <= 1; r++) {

                    if (row + r < 0 || moduleCount <= row + r) {
                        continue;
                    }

                    for (var c = -1; c <= 1; c++) {

                        if (col + c < 0 || moduleCount <= col + c) {
                            continue;
                        }

                        if (r === 0 && c === 0) {
                            continue;
                        }

                        if (dark === qrCode.isDark(row + r, col + c) ) {
                            sameCount++;
                        }
                    }
                }

                if (sameCount > 5) {
                    lostPoint += (3 + sameCount - 5);
                }
            }
        }

        // LEVEL2

        for (row = 0; row < moduleCount - 1; row++) {
            for (col = 0; col < moduleCount - 1; col++) {
                var count = 0;
                if (qrCode.isDark(row,     col    ) ) count++;
                if (qrCode.isDark(row + 1, col    ) ) count++;
                if (qrCode.isDark(row,     col + 1) ) count++;
                if (qrCode.isDark(row + 1, col + 1) ) count++;
                if (count === 0 || count === 4) {
                    lostPoint += 3;
                }
            }
        }

        // LEVEL3

        for (row = 0; row < moduleCount; row++) {
            for (col = 0; col < moduleCount - 6; col++) {
                if (qrCode.isDark(row, col) && 
                        !qrCode.isDark(row, col + 1) && 
                         qrCode.isDark(row, col + 2) && 
                         qrCode.isDark(row, col + 3) && 
                         qrCode.isDark(row, col + 4) && 
                        !qrCode.isDark(row, col + 5) && 
                         qrCode.isDark(row, col + 6) ) {
                    lostPoint += 40;
                }
            }
        }

        for (col = 0; col < moduleCount; col++) {
            for (row = 0; row < moduleCount - 6; row++) {
                if (qrCode.isDark(row, col) &&
                        !qrCode.isDark(row + 1, col) &&
                         qrCode.isDark(row + 2, col) &&
                         qrCode.isDark(row + 3, col) &&
                         qrCode.isDark(row + 4, col) &&
                        !qrCode.isDark(row + 5, col) &&
                         qrCode.isDark(row + 6, col) ) {
                    lostPoint += 40;
                }
            }
        }

        // LEVEL4
        
        var darkCount = 0;

        for (col = 0; col < moduleCount; col++) {
            for (row = 0; row < moduleCount; row++) {
                if (qrCode.isDark(row, col) ) {
                    darkCount++;
                }
            }
        }
        
        var ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
        lostPoint += ratio * 10;

        return lostPoint;       
    }

};

module.exports = QRUtil;

return module.exports; })();
__qrmod['index'] = (function(){ const module={exports:{}}; const exports=module.exports;
// Modified to work in node for this project (and some refactoring)
//---------------------------------------------------------------------

var QR8bitByte = __qrmod['QR8bitByte'];
var QRUtil = __qrmod['QRUtil'];
var QRPolynomial = __qrmod['QRPolynomial'];
var QRRSBlock = __qrmod['QRRSBlock'];
var QRBitBuffer = __qrmod['QRBitBuffer'];

function QRCode(typeNumber, errorCorrectLevel) {
	this.typeNumber = typeNumber;
	this.errorCorrectLevel = errorCorrectLevel;
	this.modules = null;
	this.moduleCount = 0;
	this.dataCache = null;
	this.dataList = [];
}

QRCode.prototype = {
	
	addData : function(data) {
		var newData = new QR8bitByte(data);
		this.dataList.push(newData);
		this.dataCache = null;
	},
	
	isDark : function(row, col) {
		if (row < 0 || this.moduleCount <= row || col < 0 || this.moduleCount <= col) {
			throw new Error(row + "," + col);
		}
		return this.modules[row][col];
	},

	getModuleCount : function() {
		return this.moduleCount;
	},
	
	make : function() {
		// Calculate automatically typeNumber if provided is < 1
		if (this.typeNumber < 1 ){
			var typeNumber = 1;
			for (typeNumber = 1; typeNumber < 40; typeNumber++) {
				var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, this.errorCorrectLevel);

				var buffer = new QRBitBuffer();
				var totalDataCount = 0;
				for (var i = 0; i < rsBlocks.length; i++) {
					totalDataCount += rsBlocks[i].dataCount;
				}

				for (var x = 0; x < this.dataList.length; x++) {
					var data = this.dataList[x];
					buffer.put(data.mode, 4);
					buffer.put(data.getLength(), QRUtil.getLengthInBits(data.mode, typeNumber) );
					data.write(buffer);
				}
				if (buffer.getLengthInBits() <= totalDataCount * 8)
					break;
			}
			this.typeNumber = typeNumber;
		}
		this.makeImpl(false, this.getBestMaskPattern() );
	},
	
	makeImpl : function(test, maskPattern) {
		
		this.moduleCount = this.typeNumber * 4 + 17;
		this.modules = new Array(this.moduleCount);
		
		for (var row = 0; row < this.moduleCount; row++) {
			
			this.modules[row] = new Array(this.moduleCount);
			
			for (var col = 0; col < this.moduleCount; col++) {
				this.modules[row][col] = null;//(col + row) % 3;
			}
		}
	
		this.setupPositionProbePattern(0, 0);
		this.setupPositionProbePattern(this.moduleCount - 7, 0);
		this.setupPositionProbePattern(0, this.moduleCount - 7);
		this.setupPositionAdjustPattern();
		this.setupTimingPattern();
		this.setupTypeInfo(test, maskPattern);
		
		if (this.typeNumber >= 7) {
			this.setupTypeNumber(test);
		}
	
		if (this.dataCache === null) {
			this.dataCache = QRCode.createData(this.typeNumber, this.errorCorrectLevel, this.dataList);
		}
	
		this.mapData(this.dataCache, maskPattern);
	},

	setupPositionProbePattern : function(row, col)  {
		
		for (var r = -1; r <= 7; r++) {
			
			if (row + r <= -1 || this.moduleCount <= row + r) continue;
			
			for (var c = -1; c <= 7; c++) {
				
				if (col + c <= -1 || this.moduleCount <= col + c) continue;
				
				if ( (0 <= r && r <= 6 && (c === 0 || c === 6) ) || 
                     (0 <= c && c <= 6 && (r === 0 || r === 6) ) || 
                     (2 <= r && r <= 4 && 2 <= c && c <= 4) ) {
					this.modules[row + r][col + c] = true;
				} else {
					this.modules[row + r][col + c] = false;
				}
			}		
		}		
	},
	
	getBestMaskPattern : function() {
	
		var minLostPoint = 0;
		var pattern = 0;
	
		for (var i = 0; i < 8; i++) {
			
			this.makeImpl(true, i);
	
			var lostPoint = QRUtil.getLostPoint(this);
	
			if (i === 0 || minLostPoint >  lostPoint) {
				minLostPoint = lostPoint;
				pattern = i;
			}
		}
	
		return pattern;
	},
	
	createMovieClip : function(target_mc, instance_name, depth) {
	
		var qr_mc = target_mc.createEmptyMovieClip(instance_name, depth);
		var cs = 1;
	
		this.make();

		for (var row = 0; row < this.modules.length; row++) {
			
			var y = row * cs;
			
			for (var col = 0; col < this.modules[row].length; col++) {
	
				var x = col * cs;
				var dark = this.modules[row][col];
			
				if (dark) {
					qr_mc.beginFill(0, 100);
					qr_mc.moveTo(x, y);
					qr_mc.lineTo(x + cs, y);
					qr_mc.lineTo(x + cs, y + cs);
					qr_mc.lineTo(x, y + cs);
					qr_mc.endFill();
				}
			}
		}
		
		return qr_mc;
	},

	setupTimingPattern : function() {
		
		for (var r = 8; r < this.moduleCount - 8; r++) {
			if (this.modules[r][6] !== null) {
				continue;
			}
			this.modules[r][6] = (r % 2 === 0);
		}
	
		for (var c = 8; c < this.moduleCount - 8; c++) {
			if (this.modules[6][c] !== null) {
				continue;
			}
			this.modules[6][c] = (c % 2 === 0);
		}
	},
	
	setupPositionAdjustPattern : function() {
	
		var pos = QRUtil.getPatternPosition(this.typeNumber);
		
		for (var i = 0; i < pos.length; i++) {
		
			for (var j = 0; j < pos.length; j++) {
			
				var row = pos[i];
				var col = pos[j];
				
				if (this.modules[row][col] !== null) {
					continue;
				}
				
				for (var r = -2; r <= 2; r++) {
				
					for (var c = -2; c <= 2; c++) {
					
						if (Math.abs(r) === 2 || 
                            Math.abs(c) === 2 ||
                            (r === 0 && c === 0) ) {
							this.modules[row + r][col + c] = true;
						} else {
							this.modules[row + r][col + c] = false;
						}
					}
				}
			}
		}
	},
	
	setupTypeNumber : function(test) {
	
		var bits = QRUtil.getBCHTypeNumber(this.typeNumber);
        var mod;
	
		for (var i = 0; i < 18; i++) {
			mod = (!test && ( (bits >> i) & 1) === 1);
			this.modules[Math.floor(i / 3)][i % 3 + this.moduleCount - 8 - 3] = mod;
		}
	
		for (var x = 0; x < 18; x++) {
			mod = (!test && ( (bits >> x) & 1) === 1);
			this.modules[x % 3 + this.moduleCount - 8 - 3][Math.floor(x / 3)] = mod;
		}
	},
	
	setupTypeInfo : function(test, maskPattern) {
	
		var data = (this.errorCorrectLevel << 3) | maskPattern;
		var bits = QRUtil.getBCHTypeInfo(data);
        var mod;
	
		// vertical		
		for (var v = 0; v < 15; v++) {
	
			mod = (!test && ( (bits >> v) & 1) === 1);
	
			if (v < 6) {
				this.modules[v][8] = mod;
			} else if (v < 8) {
				this.modules[v + 1][8] = mod;
			} else {
				this.modules[this.moduleCount - 15 + v][8] = mod;
			}
		}
	
		// horizontal
		for (var h = 0; h < 15; h++) {
	
			mod = (!test && ( (bits >> h) & 1) === 1);
			
			if (h < 8) {
				this.modules[8][this.moduleCount - h - 1] = mod;
			} else if (h < 9) {
				this.modules[8][15 - h - 1 + 1] = mod;
			} else {
				this.modules[8][15 - h - 1] = mod;
			}
		}
	
		// fixed module
		this.modules[this.moduleCount - 8][8] = (!test);
	
	},
	
	mapData : function(data, maskPattern) {
		
		var inc = -1;
		var row = this.moduleCount - 1;
		var bitIndex = 7;
		var byteIndex = 0;
		
		for (var col = this.moduleCount - 1; col > 0; col -= 2) {
	
			if (col === 6) col--;
	
			while (true) {
	
				for (var c = 0; c < 2; c++) {
					
					if (this.modules[row][col - c] === null) {
						
						var dark = false;
	
						if (byteIndex < data.length) {
							dark = ( ( (data[byteIndex] >>> bitIndex) & 1) === 1);
						}
	
						var mask = QRUtil.getMask(maskPattern, row, col - c);
	
						if (mask) {
							dark = !dark;
						}
						
						this.modules[row][col - c] = dark;
						bitIndex--;
	
						if (bitIndex === -1) {
							byteIndex++;
							bitIndex = 7;
						}
					}
				}
								
				row += inc;
	
				if (row < 0 || this.moduleCount <= row) {
					row -= inc;
					inc = -inc;
					break;
				}
			}
		}
		
	}

};

QRCode.PAD0 = 0xEC;
QRCode.PAD1 = 0x11;

QRCode.createData = function(typeNumber, errorCorrectLevel, dataList) {
	
	var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectLevel);
	
	var buffer = new QRBitBuffer();
	
	for (var i = 0; i < dataList.length; i++) {
		var data = dataList[i];
		buffer.put(data.mode, 4);
		buffer.put(data.getLength(), QRUtil.getLengthInBits(data.mode, typeNumber) );
		data.write(buffer);
	}

	// calc num max data.
	var totalDataCount = 0;
	for (var x = 0; x < rsBlocks.length; x++) {
		totalDataCount += rsBlocks[x].dataCount;
	}

	if (buffer.getLengthInBits() > totalDataCount * 8) {
		throw new Error("code length overflow. (" + 
            buffer.getLengthInBits() + 
            ">" +  
            totalDataCount * 8 + 
            ")");
	}

	// end code
	if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
		buffer.put(0, 4);
	}

	// padding
	while (buffer.getLengthInBits() % 8 !== 0) {
		buffer.putBit(false);
	}

	// padding
	while (true) {
		
		if (buffer.getLengthInBits() >= totalDataCount * 8) {
			break;
		}
		buffer.put(QRCode.PAD0, 8);
		
		if (buffer.getLengthInBits() >= totalDataCount * 8) {
			break;
		}
		buffer.put(QRCode.PAD1, 8);
	}

	return QRCode.createBytes(buffer, rsBlocks);
};

QRCode.createBytes = function(buffer, rsBlocks) {

	var offset = 0;
	
	var maxDcCount = 0;
	var maxEcCount = 0;
	
	var dcdata = new Array(rsBlocks.length);
	var ecdata = new Array(rsBlocks.length);
	
	for (var r = 0; r < rsBlocks.length; r++) {

		var dcCount = rsBlocks[r].dataCount;
		var ecCount = rsBlocks[r].totalCount - dcCount;

		maxDcCount = Math.max(maxDcCount, dcCount);
		maxEcCount = Math.max(maxEcCount, ecCount);
		
		dcdata[r] = new Array(dcCount);
		
		for (var i = 0; i < dcdata[r].length; i++) {
			dcdata[r][i] = 0xff & buffer.buffer[i + offset];
		}
		offset += dcCount;
		
		var rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
		var rawPoly = new QRPolynomial(dcdata[r], rsPoly.getLength() - 1);

		var modPoly = rawPoly.mod(rsPoly);
		ecdata[r] = new Array(rsPoly.getLength() - 1);
		for (var x = 0; x < ecdata[r].length; x++) {
            var modIndex = x + modPoly.getLength() - ecdata[r].length;
			ecdata[r][x] = (modIndex >= 0)? modPoly.get(modIndex) : 0;
		}

	}
	
	var totalCodeCount = 0;
	for (var y = 0; y < rsBlocks.length; y++) {
		totalCodeCount += rsBlocks[y].totalCount;
	}

	var data = new Array(totalCodeCount);
	var index = 0;

	for (var z = 0; z < maxDcCount; z++) {
		for (var s = 0; s < rsBlocks.length; s++) {
			if (z < dcdata[s].length) {
				data[index++] = dcdata[s][z];
			}
		}
	}

	for (var xx = 0; xx < maxEcCount; xx++) {
		for (var t = 0; t < rsBlocks.length; t++) {
			if (xx < ecdata[t].length) {
				data[index++] = ecdata[t][xx];
			}
		}
	}

	return data;

};

module.exports = QRCode;

return module.exports; })();
const QRCodeLib = __qrmod['index'];
const QRECL = __qrmod['QRErrorCorrectLevel'];

function renderQrCode(canvas, text) {
  if (!canvas || !text) return;
  const qr = new QRCodeLib(-1, QRECL.M);
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 3;
  const size = count + quiet * 2;
  const ctx = canvas.getContext('2d');
  const scale = 4;
  canvas.width = size * scale;
  canvas.height = size * scale;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.modules[r][c]) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
}


const SESSION_KEY = "custom_ui_session";
const CONTEXT_USAGE_KEY = "custom_ui_context_usage";
const STATS_KEY = "custom_ui_turn_stats";
const PENDING_KEY = "custom_ui_pending";
// 更新源选择记住在本地：下次进「关于」页还选中同一个源。
const UPDATE_SOURCE_KEY = "custom_ui_update_source";
// 兜底命令：安装码丢了、但客户手上还有内核的一次性配对码时才用得上。
// 内核那码 10 分钟就过期，所以它不是主路径。
const PAIRCODE_CMD = "cd /opt/xiaoman/app && HOME=/opt/xiaoman ./bin/zeroclaw gateway get-paircode --new";
const SETUP_CODE_CMD = "cat /opt/xiaoman/auth-gateway/setup-code.json";
// 登录页「每种情况怎么取码」的说明：按安装方式给可直接复制的命令。
// 裸机（install.sh / systemd）程序在 /opt/xiaoman/app；Docker 在容器里，
// 宿主机上没有这个路径，必须 docker exec 进容器跑。
const RECOVER_CMDS = [
  {
    label: "裸机安装（install.sh / systemd），查安装码",
    cmd: "cat /opt/xiaoman/auth-gateway/setup-code.json",
  },
  {
    label: "裸机安装，生成 10 分钟有效的一次性配对码",
    cmd: "cd /opt/xiaoman/app && HOME=/opt/xiaoman ./bin/zeroclaw gateway get-paircode --new",
  },
  {
    label: "Docker 安装，查安装码（在容器里执行）",
    cmd: 'docker exec xiaoman cat /opt/xiaoman-data/auth-gateway/setup-code.json',
  },
  {
    label: "Docker 安装，生成 10 分钟有效的一次性配对码",
    cmd: "docker exec xiaoman bash -lc 'cd /opt/xiaoman && HOME=/opt/xiaoman-data/.zeroclaw ./bin/zeroclaw --config-dir /opt/xiaoman-data/.zeroclaw gateway get-paircode --new --port 42617'",
  },
  {
    label: "密码忘了，重置登录密码（裸机与 Docker 通用）",
    cmd: "docker exec xiaoman bash -lc 'cd /opt/xiaoman && HOME=/opt/xiaoman-data/.zeroclaw ./bin/zeroclaw --config-dir /opt/xiaoman-data/.zeroclaw gateway reset-password'  # 裸机去掉 docker exec 前缀，改用 PAIRCODE_CMD 同款路径",
  },
];
localStorage.removeItem("zeroclaw_token");
const state = {
  token: "",
  page: "conversation",
  setting: "config",
  agents: [],
  agent: "complex_agent",
  sessions: [],
  sessionId: localStorage.getItem(SESSION_KEY) || "",
  ws: null,
  // 送达守望：发送后等内核首帧的计时器与待确认原文
  deliveryTimer: null,
  pendingSendText: null,
  pendingSendAt: 0,
  pendingSendMode: "",
  lastKernelFrameAt: 0,
  messages: [],
  // 待发附件：上传成功后先在预览区列出来，用户确认了才随消息发出
  pendingUploads: [],
  // 还没写进内核库的用户消息：内核只在回合正常结束时落库，
  // 回合进行中刷新页面，这条消息库里没有，只能靠本地副本撑住界面。
  unconfirmedUser: [],
  connected: false,
  sessionDrawerOpen: false,
  modelOptions: [],
  modelProvider: "",
  runtimeProfile: "default",
  thinkingLevel: "medium",
  riskProfile: "default",
  autonomyLevel: "supervised",
  autoApprove: [],
  allowedCommands: [],
  alwaysAsk: [],
  contextOpen: false,
  contextUsed: loadSessionContextUsage(localStorage.getItem(SESSION_KEY) || ""),
  contextWindow: 0,
  contextModelWindow: 0,
  contextCompacting: false,
  lastTokenSpeed: 0,
  lastTurnWaitMs: 0,
  lastInputTokens: 0,
  lastOutputTokens: 0,
  statsSessionId: "",
  turnStartedAt: 0,
  turnFirstTokenAt: 0,
  turnOutputTokens: 0,
  turnTimer: null,
  syncTimer: null,
  syncTicks: 0,
  reconnectAttempt: 0,
  reconnectTimer: null,
  thinking: false,
  typeTimer: null,
  typing: null,
  // 流式回复期间累积中的 assistant 气泡下标；null 表示当前没有在流的气泡。
  // 内核 chunk/delta 一条条到，必须并进同一气泡，否则每个字变成一条消息。
  streamingIndex: null,
  settingsLoaded: false,
  settingsAgent: "",
  // 内核在 supervised/readonly 下会停下来等审批：{request_id, tool, summary,
  // timeout_secs, receivedAt, resolved}。不持久化——刷新后旧连接上的
  // pending 审批已被内核丢弃，重建卡片只会让人误以为还能点。
  pendingApproval: null,
  approvalTimer: null,
  updateInfo: null,
  updateBusy: false,
  updateMessage: "",
  // 「关于」页的提示与输出结果。重渲染（renderAboutTab）会重建整块 HTML，
  // 直接往 DOM 里写的文字会被冲掉 —— 所以放 state，模板从 state 读。
  updateOutput: "",
  // 「关于」页自动探测正在进行中，防止重渲染时重复触发探测。
  updateProbing: false,
  updateSource: localStorage.getItem(UPDATE_SOURCE_KEY) || "",
  // 会话自定义名称：内核会话 id → 名字。存网关侧（跨浏览器也能看到）。
  sessionNames: {},
  // 人设：id → {id, title, content}，以及会话 id → 人设 id。都存网关侧。
  personas: {},
  sessionPersonas: {},
  // 设置页人设编辑器当前选中的人设 id。
  personaEditing: "",
  // 已注过人设的会话 id → 该会话当前人设 id。同一人设连着发时只在切换后的
  // 第一条消息注入一次，否则人设会跟着历史一条条累积，白烧上下文。
  personaTurns: {},
  // 内核裁剪历史后，之前注在老轮次里的人设块会被一起丢掉，人设随之失效。
  // 收到裁剪信号就把这个会话的人设标记为「已失效」，下一条消息重新注一次。
  personaStale: {},
  // 网页回复自动投递到 QQ：网页走内核 /ws/chat，这条链路没有可投递的出口
  // （内核把 WS 入口的通道身份固定成 wss，supports_outbound_send 为 false），
  // 回复默认只留在网页。每轮回复完成后由前端显式调 /auth/chat/deliver
  // 走内核 channel send 投递到 QQ，收件人恒为空=网关取 QQ 白名单第一条。
  // 已投递到 QQ 的那条回复正文。同一条回复只投一次——
  // 正常路径是 WS done 帧触发，兜底路径是轮询库补抓回复，
  // 两条路径可能都跑到，指纹比对挡住重复投递（QQ 主动消息配额有限）。
  lastDeliveredQQ: "",
};

const app = document.getElementById("app");
const pages = ["conversation", "dashboard", "plugins"];
// ===== 团队 / 子代理面板（随发行仓库同步） =====
let teamPanelEl = null;
let teamPollTimer = null;

function teamApi(action, params) {
  return api(`/auth/team/${encodeURIComponent(action)}`, {
    method: "POST", body: JSON.stringify(params || {}),
  });
}
function teamStatusLabel(s) {
  return ({ Running: "运行中", Completed: "已完成", Failed: "失败", Cancelled: "已取消", Lost: "失联", TimedOut: "超时", Paused: "暂停" })[s] || s || "未知";
}
function teamTaskHtml(t) {
  const running = t.status === "Running";
  const when = t.finished_at || t.started_at || "";
  return `<div class="card team-task-card ${running ? "running" : ""}">
    <div class="row">
      <strong class="grow">${escapeHtml(String(t.id || t.task_id || "").slice(0, 18))}</strong>
      <span class="tag ${running ? "on" : ""}">${escapeHtml(teamStatusLabel(t.status))}</span>
    </div>
    <div class="hint-inline">代理 ${escapeHtml(t.agent || "-")} · ${escapeHtml(String(when).slice(0, 19))}</div>
    ${t.error ? `<div class="note danger">${escapeHtml(String(t.error).slice(0, 160))}</div>` : ""}
    ${running ? `<div class="actions"><button class="btn danger mini" data-team-cancel="${escapeHtml(t.id || t.task_id)}">取消任务</button></div>` : ""}
  </div>`;
}
async function teamRefreshTasks() {
  const box = document.getElementById("team-task-list");
  const badge = document.getElementById("team-badge");
  if (!box) return;
  try {
    const data = await teamApi("tasks");
    const tasks = (data.tasks || []).filter((t) => t.kind === "delegate" || !t.kind);
    box.innerHTML = tasks.map(teamTaskHtml).join("") || `<div class="muted">暂无后台任务</div>`;
    const running = tasks.filter((t) => t.status === "Running").length;
    if (badge) badge.textContent = running ? String(running) : "";
    box.querySelectorAll("[data-team-cancel]").forEach((b) => {
      b.onclick = async () => {
        if (!confirm("取消这个后台任务？取消后让小满按新要求重派即可。")) return;
        b.disabled = true; b.textContent = "取消中…";
        try { await teamApi("cancel", { task_id: b.dataset.teamCancel }); await teamRefreshTasks(); }
        catch (e) { alert("取消失败：" + (e.message || e)); b.disabled = false; b.textContent = "取消任务"; }
      };
    });
  } catch (e) {
    box.innerHTML = `<div class="muted">读取失败：${escapeHtml(e.message || String(e))}</div>`;
  }
}
function teamClosePanel() {
  if (teamPollTimer) { clearInterval(teamPollTimer); teamPollTimer = null; }
  if (teamPanelEl) { teamPanelEl.remove(); teamPanelEl = null; }
}
async function teamOpenPanel() {
  teamClosePanel();
  const el = document.createElement("div");
  el.className = "team-panel";
  el.innerHTML = `<div class="row">
      <strong class="grow">团队 / 后台任务</strong>
      <div class="row-actions"><button class="btn mini" id="team-open-setting">设置</button> <button class="btn mini" id="team-close">关闭</button></div>
    </div>
    <div class="hint-inline">这里显示小满派给子代理的任务。取消后让小满按新要求重派即可。</div>
    <div id="team-task-list"><div class="loading">加载中…</div></div>`;
  document.body.appendChild(el);
  teamPanelEl = el;
  el.querySelector("#team-close").onclick = teamClosePanel;
  el.querySelector("#team-open-setting").onclick = async () => {
    teamClosePanel(); state.page = "settings"; state.setting = "team"; await renderApp();
  };
  await teamRefreshTasks();
  teamPollTimer = setInterval(teamRefreshTasks, 5000);
}

async function renderTeamTab() {
  const box = document.getElementById("setting-content");
  if (!box) return;
  let cfg;
  try { cfg = await teamApi("config"); } catch (e) { cfg = { delegates: [], rulePreview: e.message || String(e) }; }
  const ownerName = (o) => o === "complex_agent" ? "小满" : (o || "未知");
  const modeName = (m) => ({ independent: "独立模式", supervised: "监督模式", default: "默认模式" })[m] || m || "默认模式";
  const members = (cfg.delegates || []).map((d) =>
    `${escapeHtml(ownerName(d.owner))} → ${escapeHtml(d.model || d.agent)}（${escapeHtml(modeName(d.mode))}）`
  ).join("<br>") || "未配置";
  box.innerHTML = `<div class="card">
    <div class="card-title">团队 / 子代理</div>
    <div class="muted">开启后，小满可以把耗时任务交给后台成员，自己继续跟你回话；结果会自动回投 QQ。</div>
    <div class="form-section">
      <label class="form-check"><input type="checkbox" id="team-enabled" ${cfg.enabled ? "checked" : ""}>启用后台委派</label>
      <div class="field"><label>当前成员</label><div>${members}</div></div>
      <div class="field"><label>任务进展</label><div class="hint-inline">对话页顶部「团队」按钮可查看/取消后台任务。</div></div>
      <div class="hint-inline" id="team-msg"></div>
      <div class="actions"><button class="btn primary" id="team-save">保存设置</button></div>
    </div>
  </div>
  <div class="card">
    <div class="card-title">规则（写在人设里，给小满看）</div>
    <div class="hint-inline">这里可以自己改写规则，保存后立即生效，无需重启。小满会按这里的规则决定什么时候派活、怎么改任务。</div>
    <textarea id="team-rules-text" class="code-area">${escapeHtml(cfg.ruleContent || "")}</textarea>
    <div class="actions">
      <button class="btn primary" id="team-rules-save">保存规则</button>
      <button class="btn" id="team-rules-reset">重置为默认规则</button>
    </div>
  </div>`;
  const save = document.getElementById("team-save");
  if (save) save.onclick = async () => {
    save.disabled = true; save.textContent = "保存中…";
    try {
      const r = await teamApi("config_set", { enabled: document.getElementById("team-enabled").checked });
      document.getElementById("team-msg").textContent = r.enabled ? "已保存，重启内核后生效" : "已关闭";
    } catch (e) { alert("保存失败：" + (e.message || e)); }
    save.disabled = false; save.textContent = "保存设置";
  };
  const saveRules = document.getElementById("team-rules-save");
  if (saveRules) saveRules.onclick = async () => {
    saveRules.disabled = true; saveRules.textContent = "保存中…";
    try {
      const r = await teamApi("rules_save", { rules: document.getElementById("team-rules-text").value });
      document.getElementById("team-msg").textContent = r.changed ? "规则已保存" : "规则没有改动";
    } catch (e) { alert("保存失败：" + (e.message || e)); }
    saveRules.disabled = false; saveRules.textContent = "保存规则";
  };
  const reset = document.getElementById("team-rules-reset");
  if (reset) reset.onclick = async () => {
    if (!confirm("重置会覆盖你改过的规则，恢复成默认内容。继续？")) return;
    reset.disabled = true; reset.textContent = "写入中…";
    try {
      const r = await teamApi("rules_set");
      document.getElementById("team-rules-text").value = r.content || "";
      document.getElementById("team-msg").textContent = r.changed ? "已重置为默认规则" : "规则已是默认，无需改动";
    } catch (e) { alert("重置失败：" + (e.message || e)); }
    reset.disabled = false; reset.textContent = "重置为默认规则";
  };
}

const settingPages = ["config", "backup", "magpie", "models", "team", "about"];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);
}

const QQ_FACE_MAP = {
  0:"😀",1:"😄",2:"😆",3:"😊",4:"😃",5:"😁",6:"😅",7:"😂",8:"🙂",9:"😉",
  10:"😌",11:"😍",12:"😏",13:"😴",14:"😗",15:"😘",16:"😋",17:"😛",18:"😜",
  19:"😝",20:"😓",21:"😔",22:"😢",23:"😭",24:"😤",25:"😠",26:"😡",27:"😖",
  28:"😣",29:"😫",30:"😩",31:"😪",32:"😮",33:"😱",34:"😲",35:"😳",36:"😵",
  37:"😷",38:"🤒",39:"🤕",40:"🤢",41:"🤧",42:"😇",43:"😈",44:"👍",45:"👎",
  46:"👌",47:"✌",48:"🤞",49:"🙏",50:"💪",51:"❤",52:"💔",53:"💋",54:"💯",
  55:"💢",56:"💥",57:"💫",58:"💦",59:"💨",60:"🍽",61:"🎂",62:"🍾",63:"🎉",
  64:"🎊",65:"🎁",66:"🎈",67:"🎀",68:"🎂",69:"🍰",70:"🍭",71:"🍬",72:"🍫",
  73:"🍿",74:"🍩",75:"🍪",76:"🌰",77:"🥜",78:"🍯",79:"🥐",80:"🍞",81:"🥖",
  82:"🥨",83:"🧀",84:"🥚",85:"🍳",86:"🥞",87:"🥓",88:"🍔",89:"🍟",90:"🍕",
  91:"🌭",92:"🥪",93:"🌮",94:"🌯",95:"🥗",96:"🍝",97:"🍜",98:"🍲",99:"🍣",
  100:"🍱",101:"🍚",102:"🍳",103:"🍕",104:"🍤",105:"🍥",106:"🍦",107:"🍩",
  108:"🍪",109:"🎂",110:"🍰",111:"🍫",112:"🍬",113:"🍭",114:"🍮",115:"🍯",
  116:"🍼",117:"🥛",118:"☕",119:"🍵",120:"🍶",121:"🍺",122:"🍻",123:"🥂",
  124:"🍷",125:"🥃",126:"🍸",127:"🍹",128:"🍾",129:"🥂",130:"🥃",131:"🍸",
  132:"🍹",133:"🍾",134:"🥄",135:"🍴",136:"🔪",137:"🏺",138:"🌍",139:"🌎",
  140:"🌏",141:"🗺",142:"🧭",143:"🏔",144:"⛰",145:"🌋",146:"🗻",147:"🏕",
  148:"🏖",149:"🏜",150:"🏝",151:"🏞",152:"🏟",153:"🏛",154:"🏗",155:"🏘",
  156:"🏚",157:"🏠",158:"🏢",159:"🏣",160:"🏤",161:"🏥",162:"🏦",163:"🏨",
  164:"🏩",165:"🏪",166:"🏫",167:"🏬",168:"🏭",169:"🏯",170:"🏰",171:"💒",
  172:"🗼",173:"🗽",174:"⛪"
};

function parseQqFaces(text) {
  return String(text).replace(
    /<faceType=\d+,faceId="(\d+)",ext="[^"]*">/g,
    (_, faceId) => QQ_FACE_MAP[faceId] || "🙂"
  );
}

function pairCodeFromUrl() {
  return new URLSearchParams(location.search).get("code") || "";
}

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1) return "0";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, n = b;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)}${units[i]}`;
}

function magpieSourcesText(data) {
  if (!data) return "";
  const memories = Array.isArray(data.memories) ? data.memories : [];
  const models = Array.isArray(data.models) ? data.models : [];
  const lines = [];
  if (memories.length) {
    lines.push(`检测到 ${memories.length} 个记忆文件（共 ${formatBytes(data.total_bytes)}）`);
    memories.slice(0, 6).forEach((m) => lines.push(`  ${m.root}/${m.name}  ${formatBytes(m.size)}`));
    if (memories.length > 6) lines.push("  …");
  }
  if (models.length) {
    const sized = models.filter((m) => m.size > 0);
    const total = sized.reduce((sum, m) => sum + m.size, 0);
    lines.push(`检测到 ${models.length} 个模型目录（共 ${formatBytes(total)}）`);
    sized.slice(0, 8).forEach((m) => lines.push(`  ${m.dir}  ${formatBytes(m.size)}`));
    if (sized.length > 8) lines.push(`  … 共 ${sized.length} 个含权重`);
    if (data.models_dir) lines.push(`  模型根目录 ${data.models_dir}${data.model_root_exists === false ? "（目录不存在）" : ""}`);
  }
  return lines.join("\n") || "未检测到需要打包的数据";
}

async function loadMagpieSources(setOutput, backup) {
  try {
    const data = await api(`/auth/backup/sources?backup=${backup ? "1" : "0"}`);
    setOutput(`可打包内容（magpie 默认包含）\n${magpieSourcesText(data)}\n\n正在打包，请稍候…`);
  } catch (e) {
    setOutput(`预览失败：${e.message}`);
  }
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const isForm = options.body instanceof FormData;
  // Blob/File 也是二进制体，不能当普通对象 JSON.stringify——那会把文件变成 "{}"，
  // 服务端收到的是空对象，上传必然失败。
  const isBlob = typeof Blob !== "undefined" && options.body instanceof Blob;
  const isObjectBody = options.body && !isForm && !isBlob && typeof options.body === "object" && !(options.body instanceof ArrayBuffer) && !ArrayBuffer.isView(options.body);
  if (isObjectBody) options = { ...options, body: JSON.stringify(options.body) };
  if (options.body && !isForm && !isBlob && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  // 给每次请求加超时。网关在探测模型时可能顺手 reload 内核，内核 reload 期间
  // 新请求会排队甚至挂住；没有超时的话前端的按钮会永远停在「正在测试」。
  const timeoutMs = Number(options.timeoutMs || 30000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(path, { ...options, headers, cache: "no-store", credentials: "same-origin", signal: controller.signal });
  } catch (error) {
    if (error && error.name === "AbortError") {
      const timeout = new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒没响应）`);
      timeout.timeout = true;
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const reason = data && typeof data === "object" ? (data.error || data.message || data.reason) : text;
    const error = new Error(`${response.status} ${reason || response.statusText}`);
    error.status = response.status;
    // 服务端会把「下一步怎么做」放在 hint/command 里（如配对码过期时给出取新码的命令）。
    // 丢掉它们客户就只能猜，所以原样带出去。
    if (data && typeof data === "object") {
      if (data.hint) error.hint = data.hint;
      if (data.command) error.command = data.command;
      if (data.detail) error.detail = data.detail;
    }
    throw error;
  }
  return data;
}

function setError(message) {
  const box = document.getElementById("error-box");
  if (box) box.innerHTML = message ? `<div class="error">${escapeHtml(message)}</div>` : "";
}

async function loginView(message = "", extra = null) {
  let status = { configured: false, available: true };
  try { status = await api("/auth/status"); } catch (error) {
    if (!/401/.test(String(error.status || ""))) {
      app.innerHTML = `<div class="login-wrap"><div class="login-card"><h1>小满控制台</h1><div class="error">${escapeHtml(error.message)}</div></div></div>`;
      return;
    }
  }
  const code = pairCodeFromUrl();
  // 服务端给的「下一步怎么做」：提示 + 可复制的命令。
  const hint = extra && extra.hint ? `<div class="login-note">${escapeHtml(extra.hint)}</div>` : "";
  const cmd = extra && extra.command
    ? `<div class="login-note"><div class="login-note-label">在服务器执行</div>
        <div class="login-cmd-row"><code>${escapeHtml(extra.command)}</code><button class="btn btn-sm" id="copy-command" type="button">复制</button></div></div>`
    : "";
  // 首次进入分两步引导：① 设密码 ② 填安装码授权。分开展示比一长串表单好填，
  // 安装码来源（容器日志/裸机终端）按安装方式给出可复制的取码命令，折叠收纳。
  const setupBlock = status.configured ? "" : `
          <div class="login-steps">
            <div class="login-step">
              <div class="login-step-head"><span class="login-step-no">1</span>设置登录密码</div>
              <input id="login-password" type="password" autocomplete="new-password" placeholder="至少 8 位，之后在任意设备用它登录">
            </div>
            <div class="login-step">
              <div class="login-step-head"><span class="login-step-no">2</span>填安装码授权本机</div>
              <input id="setup-code" class="setup-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false"
                     placeholder="8 位大写字母数字，不会过期">
              <details class="login-more">
                <summary>装在哪里、安装码去哪找</summary>
                <p class="login-more-hint">安装码在安装结束时打印：裸机看终端，Docker 用 <code>docker logs xiaoman</code> 往后翻。找不到就按下面命令取：</p>
                ${RECOVER_CMDS.map((r, i) => `
                <div class="login-cmd-block"><div class="login-note-label">${escapeHtml(r.label)}</div>
                  <div class="login-cmd-row"><code>${escapeHtml(r.cmd)}</code><button class="btn btn-sm" id="copy-recover-${i}" type="button">复制</button></div></div>`).join("")}
                <div class="login-cmd-block"><div class="login-note-label">手上有一次性配对码（10 分钟有效）也可以用</div>
                  <input id="pair-code" type="text" autocomplete="off" spellcheck="false" placeholder="没有就不用管，留空即可">
                </div>
              </details>
            </div>
          </div>`;
  app.innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="login-brand">
          <span class="login-logo" aria-hidden="true">小</span>
          <h1>小满控制台</h1>
        </div>
        <p class="login-sub">${status.configured ? "输入密码进入，换设备也能用。" : "首次进入，两步完成设置。之后换设备只用密码。"}</p>
        ${message ? `<div class="error">${escapeHtml(message)}</div>` : ""}
        ${hint}
        ${cmd}
        ${status.configured ? `
        <div class="field">
          <label for="login-password">登录密码</label>
          <input id="login-password" type="password" autocomplete="current-password" placeholder="输入密码">
        </div>` : setupBlock}
        <button class="btn primary block" id="login-btn">${status.configured ? "进入控制台" : "设置密码并进入"}</button>
        <p class="login-foot">${status.configured ? "密码在服务端校验，浏览器不保存明文。" : "密码只存在服务端加密文件里；安装码证明你就在这台服务器上。"}</p>
      </div>
    </div>`;
  const copyBtn = document.getElementById("copy-command");
  if (copyBtn) {
    copyBtn.onclick = async () => {
      const box = copyBtn.closest(".login-cmd-row").querySelector("code");
      if (!box) return;
      try { await navigator.clipboard.writeText(box.textContent); copyBtn.textContent = "已复制"; }
      catch { copyBtn.textContent = "请手动复制"; }
    };
  }
  RECOVER_CMDS.forEach((r, i) => {
    const btn = document.getElementById(`copy-recover-${i}`);
    if (!btn) return;
    btn.onclick = async () => {
      const box = btn.closest(".login-cmd-row").querySelector("code");
      if (!box) return;
      try { await navigator.clipboard.writeText(box.textContent); btn.textContent = "已复制"; }
      catch { btn.textContent = "请手动复制"; }
    };
  });
  document.getElementById("login-btn").onclick = async () => {
    const password = document.getElementById("login-password").value;
    if (!password) { loginView("请填写密码。"); return; }
    try {
      if (status.configured) {
        await api("/auth/login", { method: "POST", body: JSON.stringify({ password }) });
      } else {
        const setupCode = document.getElementById("setup-code").value.trim();
        const pairingCode = document.getElementById("pair-code").value.trim();
        if (!setupCode && !pairingCode) { loginView("请填写安装码。"); return; }
        await api("/auth/setup", { method: "POST", body: JSON.stringify({ password, setup_code: setupCode, pairing_code: pairingCode }) });
      }
      await renderApp();
    } catch (error) {
      loginView(error.message, { hint: error.hint, command: error.command });
    }
  };
}

function normalizeHistoryMessages(messages) {
  if (Array.isArray(messages)) return messages;
  if (Array.isArray(messages?.messages)) return messages.messages;
  return [];
}

async function loadSessionMessages(sessionId) {
  if (!sessionId) return [];
  // REST 读历史用完整 session_key：展示 id 可能与其他通道的会话撞名。
  const session = state.sessions.find((s) => s.id === sessionId);
  const apiKey = session?.apiKey || sessionId;
  let list = [];
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(apiKey)}/messages`);
    list = normalizeHistoryMessages(data).map((message) => ({
      role: String(message.role || "assistant"),
      content: String(message.content ?? ""),
      created_at: message.created_at || "",
    }));
    const withTime = list.length > 1 && list.every((m) => m.created_at) &&
      new Set(list.map((m) => m.created_at)).size > 1;
    if (withTime) list.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  } catch {}
  // DB 是唯一权威：旧消息、压缩标记一律以库为准。
  // 压缩会物理删除库里的老消息，本地副本合并回来就是重复气泡，
  // 所以本地只留「内核还没写库」的那几条 user 消息（见 restoreUnsentMessages）。
  return list;
}

// 内核只在回合正常结束时把对话写库，回合进行中刷新页面，那条 user 消息库里没有。
// 判定某条本地 user 消息是否已落库：按内容尾部 40 字在库里找（内核会给 user 消息
// 加 [CURRENT DATE & TIME: ...] 前缀，整串比不中）。
function filterConfirmedUsers(dbList) {
  const list = state.unconfirmedUser || [];
  const keep = list.filter((content) => {
    const probe = String(content || "").trim().slice(-40);
    return !dbList.some((m) => m.role === "user" && (!probe || String(m.content || "").includes(probe)));
  });
  state.unconfirmedUser = keep;
  return keep;
}

// 刷新/切会话后重建界面：库里的历史 + 内核还没落库的 user 消息。
// 库里没有的那条要补回，否则回合进行中一刷新，用户刚发的消息就凭空消失。
// 补回前先按内容核对库：内核已经写库的（回合已结束）不再重复补。
function restoreUnsentMessages(sessionId, dbList) {
  const pending = loadPending()[sessionId] || {};
  let unsent = Array.isArray(pending.unconfirmed) ? pending.unconfirmed : [];
  if (!unsent.length && Array.isArray(pending.messages)) {
    // 兼容旧版 pending 结构：旧版存的是全部消息，取最后一条 user 当作未落库副本。
    const legacyUser = pending.messages.filter((m) => m && m.role === "user");
    const lastUser = legacyUser[legacyUser.length - 1];
    if (lastUser) unsent = [{ role: "user", content: String(lastUser.content || "") }];
  }
  state.unconfirmedUser = unsent.map((m) => String(m.content || "")).filter(Boolean);
  const keep = filterConfirmedUsers(dbList);
  const merged = dbList.slice();
  for (const content of keep) merged.push({ role: "user", content });
  // startedAt 留着：回合还在跑时刷新，恢复「回合进行中」要看它判断超时。
  savePending(sessionId, {
    startedAt: Number(pending.startedAt || 0) || 0,
    unconfirmed: keep.map((content) => ({ role: "user", content })),
  });
  return merged;
}

async function loadSessionView(sessionId) {
  const list = await loadSessionMessages(sessionId);
  // 从库里的原文反推这个会话最后注入的人设：刷新后内存里的记录没了，
  // 不回填的话下一条消息会把人设重复注一遍，历史里出现两份。
  if (sessionId) {
    const applied = detectPersonaApplied(list);
    if (applied) state.personaTurns[sessionId] = applied;
    else delete state.personaTurns[sessionId];
    // 老轮次被内核裁剪成占位符后，库里的原文里已没有人设块，反推必然得到空，
    // 这时把「已注过」记成空是对的（下一条会重注）。但如果库里有较新的轮次仍带
    // 人设块而更早的被裁了，反推会拿到较新那轮的人设，状态仍然正确，无需特殊处理。
  }
  return restoreUnsentMessages(sessionId, list);
}

// 回合结束后核对一次：内核写库可能比 done 帧晚几十毫秒，没写进去的继续留在本地。
async function confirmPersistedUsers() {
  if (!state.sessionId) return;
  if (!(state.unconfirmedUser || []).length) { savePending(state.sessionId, null); return; }
  try {
    const list = await loadSessionMessages(state.sessionId);
    const keep = filterConfirmedUsers(list);
    savePending(state.sessionId, keep.length
      ? { startedAt: state.turnStartedAt || 0, unconfirmed: keep.map((content) => ({ role: "user", content })) }
      : null);
  } catch {}
}

async function ensureReady() {
  const [, agentsResult, sessionsResult] = await Promise.all([
    api("/api/status").catch(() => ({})),
    api("/api/agents/available").catch(() => ({ agents: [] })),
    api("/api/sessions").catch(() => ({ sessions: [] })),
  ]);
  state.agents = agentsResult.agents || [];
  if (!state.agents.some((agent) => agent.alias === state.agent)) {
    state.agent = state.agents.find((agent) => agent.enabled)?.alias || state.agents[0]?.alias || "default";
  }
  state.sessions = (sessionsResult.sessions || []).map((session) => ({
    ...session,
    id: session.id || session.session_id,
    // session_key 是内核里的完整 DB key，REST 读历史必须用它：不同通道的会话可能
    // 撞同一个展示 id（gw_qq_default_user_xxx 与 qq_default_user_xxx），按 id 查会
    // 命中另一个会话的消息；WS 连接仍传展示 id（内核自己拼 gw_ 前缀）。
    apiKey: session.session_key || session.id || session.session_id,
  }));
  if (!state.sessions.some((session) => session.id === state.sessionId)) {
    state.sessionId = state.sessions[0]?.id || "";
  }
  state.messages = await loadSessionView(state.sessionId);
}

function updateBannerHtml() {
  const info = state.updateInfo;
  if (!info || !info.available) return "";
  // 已下载待生效：给「重启生效」
  if (info.state === "pending") {
    return `<div class="update-banner pending"><span>新版 ${escapeHtml(info.pending || info.remote || "")} 已下载，尚未重启生效。</span><button class="btn primary" id="update-apply-top">重启生效</button></div>`;
  }
  // 探测到有新版：给「下载更新」，点击直接去「关于」页
  if (info.hasUpdate && info.remote) {
    return `<div class="update-banner"><span>发现新版 ${escapeHtml(info.remote)}，当前 ${escapeHtml(info.current || "-")}。</span><button class="btn primary" id="update-open-top">下载更新</button></div>`;
  }
  return "";
}

// 下载新版。「关于」页和首页横条共用：地址优先取「关于」页输入框里的自定义地址，
// 没有就取当前选中的源预设。
// 下载改成后台任务：POST 立即返回，轮询 /auth/update/progress 画进度条。
// 慢镜像下 120MB 要几十分钟，同步等必然超时；进度条让客户知道还在下、下了多少。
async function runUpdateDownload(button, setMsg, setOutput, after) {
  button.disabled = true;
  button.textContent = "下载中…";
  if (setMsg) setMsg("正在后台下载并校验新版，服务不会中断，可看下方进度条。");
  const fmtSpeed = (bps) => {
    const n = Number(bps) || 0;
    if (n <= 0) return "计算中…";
    if (n < 1024) return `${Math.round(n)} B/s`;
    if (n < 1048576) return `${(n / 1024).toFixed(0)} KB/s`;
    return `${(n / 1048576).toFixed(1)} MB/s`;
  };
  const showProgress = (pct, msg, speed, detail) => {
    const wrap = document.getElementById("update-progress-wrap");
    const bar = document.getElementById("update-progress-bar");
    const label = document.getElementById("update-progress-label");
    if (wrap) wrap.hidden = false;
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (label) label.textContent = `${Math.max(0, Math.min(100, pct))}% · ${msg || ""} · 速度 ${fmtSpeed(speed)}`;
    if (setOutput && detail != null) setOutput(detail);
  };
  try {
    const custom = document.getElementById("about-update-url");
    const sources = (state.updateInfo && state.updateInfo.sources) || [];
    const current = state.updateSource || (sources[0] && sources[0].id) || "";
    const preset = (sources.find((s) => s.id === current) || {}).url || "";
    const url = (custom && custom.value.trim()) || preset;
    let r;
    let tookOver = false;
    try {
      r = await api("/auth/update/download", { method: "POST", body: { url } });
    } catch (e) {
      // 409 = 已有下载占着锁。查进度分两种情况：updated_at 超过 10 分钟没动
      // 是死锁，网关侧 cancel 清锁后重试一次；还新鲜说明后台真在下——不报错，
      // 直接接管下面的进度轮询。之前这里一律抛 409 显示成「下载失败」，用户
      // 以为坏了，其实下载一直在跑（.48 实测根因之一）。
      if (!String(e.message || "").includes("409")) throw e;
      let p = null;
      try { p = await api("/auth/update/progress", { timeoutMs: 15000 }); } catch {}
      const age = p && p.updated_at ? Date.now() - new Date(p.updated_at).getTime() : Infinity;
      // 网关已把「无存活下载进程」的残留进度判成 idle，这里把 idle/过期都当死锁处理：
      // cancel 清锁后重试一次，不让一份残留进度把用户挡在 409 外。
      const locking = p && p.status === "downloading";
      if (!locking || age > 10 * 60 * 1000) {
        await api("/auth/update/cancel", { method: "POST" }).catch(() => {});
        r = await api("/auth/update/download", { method: "POST", body: { url } });
      } else if (locking) {
        tookOver = true;
        if (setMsg) setMsg("已有下载正在进行，进度见下方。");
      } else {
        throw e;
      }
    }
    if (!tookOver && setOutput) setOutput(r.output || "已在后台开始下载");
    // 轮询进度：每 2 秒一次，直到终态（done/error）。不限总时长，慢源想下多久就下多久。
    let idleCount = 0;
    let restarted = 0;
    for (;;) {
      let p;
      try {
        p = await api("/auth/update/progress", { timeoutMs: 15000 });
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      const pct = Number(p.pct) || 0;
      const speed = Number(p.speed) || 0;
      const doneB = Number(p.done) || 0, totalB = Number(p.total) || 0;
      const fmtB = (b) => `${(b / 1048576).toFixed(1)} MB`;
      let eta = "";
      if (speed > 0 && totalB > doneB) {
        const sec = Math.round((totalB - doneB) / speed);
        eta = sec >= 60 ? ` · 还需约 ${Math.ceil(sec / 60)} 分钟` : ` · 还需约 ${sec} 秒`;
      }
      const detail = totalB > 0
        ? `已下载 ${fmtB(doneB)} / ${fmtB(totalB)}\n下载速度 ${fmtSpeed(speed)}${eta}\n${p.message || ""}\n文件：${p.file || ""}`
        : `${p.message || "准备下载…"}\n下载速度 ${fmtSpeed(speed)}`;
      showProgress(pct, p.message || "下载中", speed, detail);
      if (p.status === "done") {
        if (setMsg) setMsg(`新版 ${p.pending || ""} 已下载校验，点击「重启生效」才会中断服务。`);
        break;
      }
      if (p.status === "error") {
        throw new Error(p.message || "下载失败，详情见 download.log");
      }
      // 后台下载进程已退出（网关判定无存活进程时返回 idle）：清掉残留锁再重试一次，
      // 而不是抛「下载任务未启动」把用户留在原地。
      if (p.status === "idle" && ++idleCount > 2) {
        if (restarted < 1) {
          restarted += 1;
          idleCount = 0;
          await api("/auth/update/cancel", { method: "POST" }).catch(() => {});
          try {
            const rr = await api("/auth/update/download", { method: "POST", body: { url } });
            if (setOutput) setOutput((rr && rr.output) || "下载进程已退出，已自动重新开始下载");
            continue;
          } catch {
            throw new Error("下载任务未启动");
          }
        }
        throw new Error("下载任务未启动");
      }
      if (p.status !== "idle") idleCount = 0;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    // 下载完状态变成 pending，要重新拉一次才能拿到 pending 版本号；
    // 直接清空 updateInfo 会让横条和「重启生效」按钮一起消失。
    try {
      state.updateInfo = await api("/auth/update/status");
    } catch {
      state.updateInfo = null;
    }
    await refreshUpdateBanner();
    if (after) await after();
  } catch (error) {
    if (setMsg) setMsg(`下载失败：${error.message}`);
    if (setOutput) setOutput(error.message);
    button.disabled = false;
    button.textContent = "下载更新";
  }
}

async function applyUpdateWithConfirm() {
  if (!confirm("重启并应用新版？服务会短暂中断，请先保存正在编辑的内容。")) return;
  state.updateBusy = true;
  const buttons = document.querySelectorAll("#update-apply-top, #about-apply");
  buttons.forEach((button) => { button.disabled = true; button.textContent = "正在重启…"; });
  state.updateMessage = "正在重启并应用新版，页面会短暂断开，请稍后刷新。";
  let refused = null;
  try {
    const r = await api("/auth/update/apply", { method: "POST" });
    if (r && r.ok === false) refused = r.error || "新版本暂不可应用";
  } catch (error) {
    // 409/400 是网关明确拒绝（如没有待应用新版）；网络错误才是 apply 停服的预期现象。
    const status = Number(error && error.status || 0);
    if (status === 409 || status === 400) {
      refused = String(error.message || "").replace(/^\d+\s*/, "") || "新版本暂不可应用";
    }
  }
  if (refused) {
    state.updateBusy = false;
    state.updateMessage = "应用失败：" + refused;
    buttons.forEach((button) => { button.disabled = false; button.textContent = "重启生效"; });
    const msgEl = document.getElementById("about-update-msg");
    if (msgEl) msgEl.textContent = state.updateMessage;
    alert("应用失败：" + refused);
    return;
  }
  setTimeout(() => { location.reload(); }, 4500);
}

function shell(content) {
  app.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">X</div>
          <div><div class="brand-name">小满</div><div class="brand-sub">自建控制台</div></div>
        </div>
        <nav class="nav">
          ${pages.map((page) => `<button data-page="${page}" class="${page === state.page ? "active" : ""}">${pageLabel(page)}</button>`).join("")}
        </nav>
        <div class="sidebar-foot">
          <button id="settings-btn" class="${state.page === "settings" ? "active" : ""}">⚙ 设置</button>
          <div class="hint">已连接 · ${escapeHtml(state.agent)}</div>
          <button id="logout-btn">退出登录</button>
        </div>
      </aside>
      <main class="main ${state.page === "conversation" ? "main-chat" : ""}">
        <div id="error-box"></div>
        <div id="update-banner-slot">${updateBannerHtml()}</div>
        ${content}
      </main>
    </div>`;
  const topOpen = document.getElementById("update-open-top");
  if (topOpen) topOpen.onclick = async () => {
    state.page = "settings";
    state.setting = "about";
    await renderApp();
  };
  const topApply = document.getElementById("update-apply-top");
  if (topApply) topApply.onclick = applyUpdateWithConfirm;
  app.querySelectorAll(".nav button").forEach((button) => {
    button.onclick = async () => {
      state.page = button.dataset.page;
      await renderApp();
    };
  });
  document.getElementById("settings-btn").onclick = async () => {
    state.page = "settings";
    await renderApp();
  };
  document.getElementById("logout-btn").onclick = async () => {
    try { await api("/auth/logout", { method: "POST" }); } catch {}
    localStorage.removeItem(SESSION_KEY);
    state.sessionId = "";
    disconnect();
    loginView();
  };
}

function pageLabel(page) {
  return {
    conversation: "对话", dashboard: "概览", plugins: "插件", settings: "设置",
  }[page] || page;
}

function settingLabel(page) {
  return {
    config: "配置", backup: "备份", magpie: "magpie", models: "模型", team: "团队", about: "关于",
  }[page] || page;
}

async function refreshUpdateBanner() {
  const slot = document.getElementById("update-banner-slot");
  if (!slot) return;
  slot.innerHTML = updateBannerHtml();
  const open = document.getElementById("update-open-top");
  if (open) open.onclick = () => runUpdateDownload(open, null, null, async () => {
    state.page = "settings";
    state.setting = "about";
    await renderApp();
  });
  // 横条是全局提示，下载结果也写到全局 state，
  // 这样跳到「关于」页后仍能看到「已下载，点击重启生效」。
  const apply = document.getElementById("update-apply-top");
  if (apply) apply.onclick = applyUpdateWithConfirm;
}

async function renderApp() {
  let auth = null;
  try { auth = await api("/auth/status"); } catch {}
  if (auth && !auth.authenticated) { loginView(); return; }
  state.token = state.token || "session";
  try {
    await ensureReady();
    await loadSessionNames();
    await loadPersonas();
  } catch (error) {
    if (/401|403|Unauthorized/i.test(error.message)) {
      try { await api("/auth/logout", { method: "POST" }); } catch {}
      loginView("登录已失效，请重新输入密码。");
    } else {
      loginView(error.message);
    }
    return;
  }
  if (!state.updateInfo && !state.updateStatusBusy && !state.updateProbing) {
    // 静默拉一次更新状态：带 probe，这样首页横条能提示「发现新版」。
    // 后端 probe 走 check-fast（只拉 VERSION 比版本号），慢源也就多等一会儿，
    // 而且是异步的，不阻塞首屏渲染。
    state.updateStatusBusy = true;
    state.updateProbing = true;
    const src = state.updateSource || "";
    api(`/auth/update/status?probe=1${src ? `&source=${encodeURIComponent(src)}` : ""}`, { timeoutMs: 120000 })
      .then((info) => {
        state.updateInfo = info || null;
        refreshUpdateBanner();
      }).catch(() => {}).finally(() => { state.updateStatusBusy = false; state.updateProbing = false; });
  }
  if (state.page === "conversation" && (!state.settingsLoaded || state.settingsAgent !== state.agent)) {
    // 不阻塞首屏：先出页面，设置回来再局部刷新下拉与按钮
    const agentAtLoad = state.agent;
    loadChatSettings().then(() => {
      state.settingsLoaded = true;
      state.settingsAgent = agentAtLoad;
      if (state.page === "conversation" && state.settingsAgent === state.agent) refreshComposerControls();
    }).catch(() => {});
  }
  const views = {
    conversation: renderConversation,
    dashboard: renderDashboard,
    plugins: renderPlugins,
    settings: renderSettings,
  };
  await views[state.page]();
}

function pageHead(title, subtitle, action = "") {
  return `<div class="page-head"><div><h2>${title}</h2><p>${subtitle}</p></div>${action}</div>`;
}

async function renderDashboard() {
  let status = {};
  let cost = {};
  let sessions = [];
  let memory = [];
  try { status = await api("/api/status"); } catch (error) { setError(error.message); }
  try { cost = (await api("/api/cost")).cost || {}; } catch {}
  try { sessions = (await api("/api/sessions")).sessions || []; } catch {}
  try { memory = (await api("/api/memory")).entries || []; } catch {}
  let dashModel = null;
  try { dashModel = await api(`/auth/dashboard/model?agent=${encodeURIComponent(state.agent)}`); } catch {}
  const modelCell = !dashModel || !dashModel.value
    ? `<span class="hint-inline">未接入模型</span>`
    : `${reachBadge(dashModel.status)} ${escapeHtml(dashModel.label)}<span class="tag ${dashModel.status === "online" ? "on" : dashModel.status === "offline" ? "off" : ""}">${dashModel.status === "online" ? "在线" : dashModel.status === "offline" ? "离线" : dashModel.status === "needkey" ? "缺 Key" : "未连"}</span>`;
  const channels = status.channels || {};
  const channelCount = Object.values(channels).filter(Boolean).length;
  const components = status.health?.components || {};
  const errors = Object.values(components).filter((item) => item.status === "error").length;
  shell(`
    ${pageHead("概览", "当前实例的运行状态与用量", `<button class="btn" id="dash-refresh">刷新数据</button>`)}
    <div class="grid cards">
      <div class="card"><div class="card-title">版本</div><div class="card-value">${escapeHtml(status.version || "-")}</div></div>
      <div class="card"><div class="card-title">模型</div><div class="card-value small">${modelCell}</div></div>
      <div class="card"><div class="card-title">运行时间</div><div class="card-value">${formatDuration(status.uptime_seconds)}</div></div>
      <div class="card"><div class="card-title">会话数</div><div class="card-value">${sessions.length}</div></div>
      <div class="card"><div class="card-title">记忆条数</div><div class="card-value">${memory.length}</div></div>
      <div class="card"><div class="card-title">今日费用</div><div class="card-value">$${Number(cost.daily_cost_usd || 0).toFixed(4)}</div></div>
      <div class="card"><div class="card-title">请求数</div><div class="card-value">${cost.request_count || 0}</div></div>
      <div class="card"><div class="card-title">异常组件</div><div class="card-value ${errors ? "text-danger" : "text-accent"}">${errors}</div></div>
    </div>
    <div class="grid two">
      <div class="card">
        <div class="card-title">通道</div>
        <div class="list">${Object.entries(channels).slice(0, 30).map(([name, enabled]) => `
          <div class="row"><span class="status-dot ${enabled ? "ok" : ""}"></span><span class="grow">${escapeHtml(name)}</span><span class="tag ${enabled ? "on" : "off"}">${enabled ? "启用" : "关闭"}</span></div>
        `).join("") || `<div class="empty">没有通道</div>`}</div>
        <div class="hint-inline">启用 ${channelCount} / ${Object.keys(channels).length}</div>
      </div>
      <div class="card">
        <div class="card-title">最近日志</div>
        <div class="list" id="dash-logs">加载中…</div>
      </div>
    </div>`);
  document.getElementById("dash-refresh").onclick = () => renderApp();
  try {
    const logs = (await api("/api/logs?limit=8")).events || [];
    document.getElementById("dash-logs").innerHTML = logs.map((log) => `
      <div class="row"><span class="status-dot ${log.severity_text === "ERROR" ? "err" : "ok"}"></span><span class="grow">${escapeHtml(log.message || "")}</span><span class="muted">${escapeHtml(formatTime(log["@timestamp"]))}</span></div>
    `).join("") || `<div class="empty">暂无日志</div>`;
  } catch (error) {
    document.getElementById("dash-logs").innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
  }
}

function formatDuration(seconds) {
  const n = Number(seconds || 0);
  if (n < 60) return `${Math.round(n)} 秒`;
  if (n < 3600) return `${Math.floor(n / 60)} 分`;
  if (n < 86400) return `${Math.floor(n / 3600)} 小时`;
  return `${Math.floor(n / 86400)} 天`;
}

function formatTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value || "");
  return d.toLocaleString("zh-CN", { hour12: false });
}

function formatTokensCompact(value) {
  const n = Math.max(0, Number(value || 0));
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k >= 100 || Number.isInteger(k) ? Math.round(k) : k.toFixed(1)}K`;
  }
  const m = n / 1_000_000;
  return `${m >= 10 || Number.isInteger(m) ? Math.round(m) : m.toFixed(1)}M`;
}

function newSessionId() {
  return globalThis.crypto?.randomUUID?.() || `s-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

function sessionLabel(session, index) {
  // 用户自定义的名字优先——存在网关侧，换浏览器/换机器登录也还在。
  const custom = String((state.sessionNames || {})[session?.id] || "").trim();
  if (custom) return custom;
  // 内核自动生成的标题（模型根据对话内容起名）排在自定义名之后。
  const title = String(session?.title || "").trim();
  if (title) return title;
  const raw = String(session?.name || "").trim();
  const looksLikeId = !raw || raw === session?.id || /^s-\d/.test(raw) || /^[0-9a-f-]{16,}$/i.test(raw);
  return looksLikeId ? `会话 ${index + 1}` : raw;
}

// 会话名存在网关侧（跨浏览器、跨机器都能看到），启动时拉一次。
async function loadSessionNames() {
  try {
    const r = await api("/auth/session-names");
    const names = r && r.names && typeof r.names === "object" ? r.names : {};
    state.sessionNames = names;
  } catch {
    state.sessionNames = {};
  }
}

// 人设库 + 会话绑定都在网关侧，启动时一起拉。
async function loadPersonas() {
  try {
    const r = await api("/auth/personas");
    const personas = r && r.personas && typeof r.personas === "object" ? r.personas : {};
    const mapping = r && r.sessionPersonas && typeof r.sessionPersonas === "object" ? r.sessionPersonas : {};
    state.personas = personas;
    state.sessionPersonas = mapping;
  } catch {
    state.personas = {};
    state.sessionPersonas = {};
  }
}

// 会话当前选中的人设 id（空串 = 默认人设）。
function sessionPersonaId(sessionId) {
  return String((state.sessionPersonas || {})[sessionId] || "").trim();
}

// 人设提示词正文；没有选中或人设被删了就是空串。
function sessionPersonaPrompt(sessionId) {
  const pid = sessionPersonaId(sessionId);
  if (!pid) return "";
  return String((state.personas || {})[pid]?.content || "").trim();
}

// 内核 WS 协议没有 system 角色可插，人设只能拼在用户正文最前面。
// 标记块在渲染时剥掉，气泡里只显示用户真正打的字。
// 开标记带人设 id 和内容指纹：刷新页面后从落库原文就能反推「这个会话最后注的是
// 哪个人设」，不用靠内存记（刷新就没了），也不会重复注第二份。
const PERSONA_MARK = "[PERSONA]";
const PERSONA_RESET_ID = "default";
// FNV-1a 32bit：人设内容改了指纹就变，下一条消息自动按新内容重注一次。
function personaRev(text) {
  let h = 0x811c9dc5;
  const s = String(text || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
// 人设键 = id@内容指纹。没选人设返回 ""。
function personaKey(id, content) {
  const key = String(id || "").trim();
  if (!key) return "";
  return `${key}@${personaRev(content)}`;
}
function personaBlock(prompt, id, rev) {
  const text = String(prompt || "").trim();
  // 开标记把 id 和指纹写在方括号里，闭合标记保持 [PERSONA]：
  // 渲染时按方括号整体剥，反推时从同一处读 id。
  return `[PERSONA id=${id || PERSONA_RESET_ID} rev=${rev || "0"}]\n${text}\n${PERSONA_MARK}\n\n`;
}
function stripPersonaBlock(text) {
  return String(text || "").replace(/\[\s*PERSONA[^\]\n]*\]\n[\s\S]*?\n\[\s*PERSONA\s*\]\n*/g, "");
}
// 从落库原文反推这个会话最后注入的人设键。从没注过返回 ""。
// default（切回默认人设时注入的撤销说明）也记上：它同样改变了模型行为，刷新后
// 不能当成「没注过」又注一遍。
function detectPersonaApplied(messages) {
  let applied = "";
  for (const m of messages || []) {
    if (String(m.role || "") !== "user") continue;
    const re = /\[\s*PERSONA\s+id=([^\s\]]+)(?:\s+rev=([^\s\]]+))?\]/g;
    let match;
    while ((match = re.exec(String(m.content || ""))) !== null) {
      const id = String(match[1] || "").trim();
      const rev = String(match[2] || "0").trim();
      applied = id === PERSONA_RESET_ID ? "default" : `${id}@${rev}`;
    }
  }
  return applied;
}

// 当前会话应生效的人设状态："default" = 默认人设；"id@指纹" = 某个人设。
function personaTargetState(sessionId) {
  const id = sessionPersonaId(sessionId);
  if (!id) return "default";
  return personaKey(id, sessionPersonaPrompt(sessionId));
}
// 要不要注一次人设。applied 是这个会话当前生效的状态（"" = 从没注过）。
function personaNeedsInjection(applied, target) {
  if (applied === target) return false;
  // 从没注过、目标本来就是默认人设 → 不用注，默认人设本来就在生效。
  if (!applied && target === "default") return false;
  return true;
}

// 会话页「团队」旁边的人设下拉框。人设按会话生效，切了下一条消息才注进去。
function personaSelectHtml() {
  const current = sessionPersonaId(state.sessionId);
  const options = Object.values(state.personas || {})
    .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === current ? "selected" : ""}>${escapeHtml(p.title)}</option>`)
    .join("");
  return `<select id="persona-select" class="persona-select" title="人设">
    <option value="" ${!current ? "selected" : ""}>默认人设</option>
    ${options}
  </select>`;
}

const THINKING_LEVELS = [
  ["off", "关闭"], ["minimal", "极少"], ["low", "低"],
  ["medium", "中"], ["high", "高"], ["max", "最高"],
];
const AUTONOMY_LEVELS = [
  ["readonly", "只读", "禁写禁命令，只看不动"],
  ["supervised", "监督", "工具全放行；危险命令弹审批，可 QQ 回 1/2/3 授权"],
  ["full", "全权限", "全自动：重定向/写文件/子代理全通，高危不弹审批（无人值守）"],
];

// 档位预设：切档时连白名单、工具挂载和审批策略一起写，一次批量提交。
// 参考 Claude Code 的三档语义：
//   只读=禁写禁命令；监督=工具全挂（含 file_write）+ 常用命令直过、危险命令弹审批
//   （审批会推 QQ，回 1/2/3 授权）；全权限=真全自动（工具全挂、重定向通、子代理通、
//   高危不弹，对应 bypassPermissions 无人值守模式）。
// allowed_tools=[] 是「不限挂载」（内核 effective_allowed_tools：空= None）——
// 这是修「file_write 没挂载」的关键：老模板里 allowed_tools=["shell","memory"]
// 会把其他工具全过滤掉，而旧切档只写 auto_approve（审批豁免）根本碰不到挂载。
const AUTONOMY_PRESETS = {
  readonly: {
    commands: [],
    tools: [],
  },
  supervised: {
    commands: ["ls", "cat", "git", "pwd", "echo", "find", "grep", "head", "tail", "wc", "date", "which", "whoami", "curl", "python3", "node", "bash", "sh", "mkdir", "cp", "mv", "touch", "chmod", "rm"],
    tools: ["shell", "memory", "file_read", "file_write", "browser", "web_search"],
  },
  full: {
    commands: ["*"],
    tools: ["shell", "memory", "file_read", "file_write", "browser", "web_search", "web_fetch", "image", "code_execution"],
  },
};

async function applyAutonomyPreset(rp, level) {
  const preset = AUTONOMY_PRESETS[level] || AUTONOMY_PRESETS.supervised;
  const settings = [
    { path: `risk_profiles.${rp}.level`, value: level },
    { path: `risk_profiles.${rp}.allowed_commands`, value: JSON.stringify(preset.commands) },
    { path: `risk_profiles.${rp}.auto_approve`, value: JSON.stringify(preset.tools) },
  ];
  // 只读档不放开挂载（保留 profile 现值，file_write 等自然不在），监督/全权限才不限挂载。
  if (level !== "readonly") {
    settings.push({ path: `risk_profiles.${rp}.allowed_tools`, value: "[]" });
  }
  if (level === "full") {
    // full = trusted escape hatch：allowed_commands=["*"] + block_high_risk=false
    // 一起才解锁 shell 重定向等语法闸（内核 policy.rs 只认这对组合）。
    // delegation_policy.mode 是 prop 叶子，值 "allow" 放开子代理/团队工具。
    settings.push({ path: `risk_profiles.${rp}.block_high_risk_commands`, value: "false" });
    settings.push({ path: `risk_profiles.${rp}.delegation_policy.mode`, value: "allow" });
  } else if (level === "supervised") {
    // 从 full 切回监督档必须把这两个开关写回去，否则高危命令不再弹审批
    // （block_high_risk=false 是留在 profile 里的持久状态）。
    settings.push({ path: `risk_profiles.${rp}.block_high_risk_commands`, value: "true" });
    settings.push({ path: `risk_profiles.${rp}.delegation_policy.mode`, value: "forbidden" });
  }
  await api("/auth/chat/settings", { method: "POST", body: { settings } });
  state.allowedCommands = preset.commands.slice();
  state.autoApprove = preset.tools.slice();
}

function modelGroup(value) {
  const v = String(value || "");
  // 只认 magpie 自己的端点（magpie:// 协议、/magpie 路径、3425 网关端口），
  // 不要把任意 :端口/v1 的 OpenAI 兼容端点（如本地 llama.cpp）误判成路由组
  return /^magpie:\/\//i.test(v) || /\/magpie\//i.test(v) || /:3425\//.test(v) ? "magpie" : "custom";
}

function modelOptionLabel(value) {
  const parts = String(value || "").split(".");
  if (parts.length >= 3) return `${parts[1]}/${parts.slice(2).join(".")}`;
  return parts[parts.length - 1] || String(value || "");
}

function modelDisplayName(entry) {
  const [value, , display] = entry;
  if (display && display !== value && display !== "default" && display !== "custom") return display;
  const parts = String(value || "").split(".");
  if (parts.length >= 3) return `${parts[1]}/${parts.slice(2).join(".")}`;
  return parts[parts.length - 1] || String(value || "");
}

function renderModelOptions() {
  const current = state.modelProvider;
  if (!state.modelOptions.length) return `<option value="">暂无模型</option>`;
  const seen = new Set();
  const rows = [];
  for (const entry of state.modelOptions) {
    const [value, uri] = entry;
    if (seen.has(value)) continue;
    seen.add(value);
    const name = modelDisplayName(entry);
    const isMagpie = modelGroup(`${value} ${uri}`) === "magpie";
    const label = isMagpie ? `${name || value}（路由组）` : name;
    const title = [name, value, uri].filter(Boolean).join(" · ");
    rows.push(`<option value="${escapeHtml(value)}" title="${escapeHtml(title)}" ${value === current ? "selected" : ""}>${escapeHtml(label)}</option>`);
  }
  return rows.join("") || `<option value="">暂无模型</option>`;
}

async function loadChatSettings() {
  const status = await api(`/auth/models/status?agent=${encodeURIComponent(state.agent)}`).catch(() => null);
  if (!status) return;
  const chat = status.chat || {};
  const currentProvider = String(chat.provider || status.current || "");
  const checked = Array.isArray(status.checked) ? status.checked : [];
  const checkedSet = new Set(checked);
  const options = new Map();
  const dupSeen = new Map();
  for (const item of status.custom || []) {
    if (!item || !item.value) continue;
    const value = String(item.value);
    const model = String(item.model || "");
    if (!model || model === "default" || model === "custom") continue;
    if (checkedSet.size && !checkedSet.has(value) && value !== currentProvider) continue;
    // 同一 model+uri 的重复登记（历史 save-multi 幂等修复前的遗留）只显示一条：
    // 当前选中的别名优先，否则保留字典序最小的，避免下拉框出现多行同名模型。
    const dupKey = `${model}|${item.uri || ""}`;
    const existing = dupSeen.get(dupKey);
    if (existing) {
      const prefer = (value === currentProvider) !== (existing.value === currentProvider)
        ? (value === currentProvider ? value : existing.value)
        : (value < existing.value ? value : existing.value);
      if (prefer !== existing.value) {
        options.delete(existing.value);
        dupSeen.set(dupKey, { value: prefer, uri: String(item.uri || ""), model });
        options.set(prefer, { uri: String(item.uri || ""), model });
      }
      continue;
    }
    dupSeen.set(dupKey, { value, uri: String(item.uri || ""), model });
    options.set(value, { uri: String(item.uri || ""), model });
  }
  for (const group of status.groups || []) {
    if (!group || !group.provider) continue;
    const value = String(group.provider);
    if (checkedSet.size && !checkedSet.has(value) && value !== currentProvider) continue;
    options.set(value, { uri: "magpie://" + (group.id || ""), model: String(group.name || group.id || "") });
  }
  state.modelOptions = [...options.entries()]
    .map(([value, info]) => [value, info.uri, info.model])
    .sort((a, b) => a[0].localeCompare(b[0]));
  const thinkingLevel = String(chat.thinking_level || "");
  const autonomyLevel = String(chat.autonomy_level || chat.autonomy_agent || "");
  // 后端返回的当前模型可能不在可选列表里：只填了地址没选具体模型的占位供应商、
  // 或已被删除的模型。这时下拉框不能显示一个对不上的名字，按列表第一项显示。
  const currentUsable = state.modelOptions.some(([value]) => value === currentProvider);
  state.modelProvider = currentUsable
    ? currentProvider
    : String(state.modelOptions[0]?.[0] || currentProvider || "");
  state.runtimeProfile = String(chat.runtime_profile || "default");
  state.thinkingLevel = THINKING_LEVELS.some(([value]) => value === thinkingLevel) ? thinkingLevel : "medium";
  state.riskProfile = String(chat.risk_profile || "default");
  state.autonomyLevel = AUTONOMY_LEVELS.some(([value]) => value === autonomyLevel) ? autonomyLevel : "supervised";
  state.autoApprove = parseStrArray(chat.auto_approve);
  state.allowedCommands = parseStrArray(chat.allowed_commands);
  // 老配置只把 level 改成 full 而没带 trusted escape hatch（allowed_commands=["*"] +
  // block_high_risk=false）时，自动补写一遍预设——否则重定向/高危命令仍被拦，
  // 表现为「档位是 full 却这个不让跑」。
  if (state.autonomyLevel === "full") {
    const legacyFull = !state.allowedCommands.includes("*")
      || String(chat.block_high_risk_commands) === "true";
    if (legacyFull) applyAutonomyPreset(state.riskProfile, "full").catch(() => {});
    state.allowedCommands = ["*"];
    state.autoApprove = [...new Set([...state.autoApprove, ...AUTONOMY_PRESETS.full.tools])];
  }
  state.alwaysAsk = parseStrArray(chat.always_ask);
  // 打开页面就带上真实窗口，避免一直落在 32000 兜底
  const maxCtx = Number(chat.max_context_tokens || 0);
  if (maxCtx > 0) state.contextWindow = maxCtx;
  const guessed = guessModelContextWindow(chat.model || currentProvider || "");
  if (guessed > 0) state.contextModelWindow = guessed;
  updateContextChip();
}

async function writeChatSetting(path, value) {
  await api("/auth/chat/setting", {
    method: "POST",
    body: JSON.stringify({ path, value }),
  });
}

// 内核把 Vec<String> 读成 JSON 字符串或逗号串，写入接受 JSON 数组文本。
function parseStrArray(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  const raw = String(value || "").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
    } catch { /* fall through */ }
  }
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function autonomyLabel(level) {
  const hit = AUTONOMY_LEVELS.find(([value]) => value === (level || state.autonomyLevel));
  return hit ? hit[1] : "监督";
}

// 始终允许：除本会话 session_allowlist 外，写回 risk_profile.auto_approve，重启不丢。
async function persistAlwaysAllow(tool) {
  const name = String(tool || "").trim();
  if (!name) return;
  const list = parseStrArray(state.autoApprove);
  if (list.includes(name)) return;
  list.push(name);
  await writeChatSetting(`risk_profiles.${state.riskProfile}.auto_approve`, JSON.stringify(list));
  state.autoApprove = list;
}

// 把命令主词加进白名单——审批通过仍可能被策略拦，白名单才是硬边界。
async function persistAllowCommand(command) {
  const base = String(command || "").trim().split(/\s+/)[0] || "";
  if (!base || base.includes(";") || base.includes("|") || base.includes("`")) return;
  const list = parseStrArray(state.allowedCommands);
  if (list.includes(base) || list.includes("*")) return;
  list.push(base);
  await writeChatSetting(`risk_profiles.${state.riskProfile}.allowed_commands`, JSON.stringify(list));
  state.allowedCommands = list;
}

// 按模型名猜原生上下文上限；认不出就返回 0，绝不编造
function guessModelContextWindow(modelName) {
  const m = String(modelName || "").toLowerCase();
  if (!m) return 0;
  if (m.includes("qwen4") || m.includes("qwen-4") || /qwen.*35b|qwen.*27b/.test(m)) return 262144;
  if (m.includes("qwen")) return 131072;
  if (m.includes("gpt-4o") || m.includes("gpt-4.1") || m.includes("gpt-4-turbo")) return 128000;
  if (m.includes("gpt-4") || m.includes("gpt-3.5")) return 128000;
  if (m.includes("claude-3") || m.includes("claude-sonnet") || m.includes("claude-opus") || m.includes("claude-haiku")) return 200000;
  return 0;
}

function estimateTextTokens(text) {
  const s = String(text || "");
  let cjk = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xac00 && code <= 0xd7af)) cjk += 1;
  }
  return Math.ceil(cjk * 1.6 + (s.length - cjk) * 0.35);
}

function estimateSessionTokens() {
  // 人格、工具定义等常驻提示词约占 3800 token，随会话消息增长累加。
  // 压缩标记之前的消息已被内核丢弃，估算必须从标记处截断，否则压完仍是虚高满格。
  const resident = 3800;
  // 标记必须整条精确匹配：内核落库的标记是独立的一条 user 消息，内容恰好等于
  // 这句。子串匹配会命中助手正文里提到这句的地方（用户问过压缩机制时回答里
  // 会复述），一命中就从回答处截断，把水位估成个位数百分比。
  // role 也不做限定：内核落库的标记 role 就是 user，加 role !== "user" 反而
  // 让真标记永远识别不到。
  const marker = "[earlier turns omitted to fit the context window]";
  let msgs = state.messages;
  for (let i = 0; i < msgs.length; i++) {
    if (String(msgs[i].content || "").trim() === marker) { msgs = msgs.slice(i); break; }
  }
  const messages = msgs.reduce((sum, m) => sum + estimateTextTokens(m.content) + 4, 0);
  return resident + messages;
}

function contextNumbers() {
  // 窗口优先显示模型原生上限（如 35B 的 262144），其次内核上报的压缩线；
  // 「剩余」按原生窗口显示，「百分比」才按压缩线（触顶会压缩）算。
  const nativeWindow = guessModelContextWindow(state.modelProvider || "") || state.contextModelWindow || 0;
  const compactionLine = state.contextWindow || 200000;
  const windowTokens = nativeWindow || compactionLine;
  const estimated = estimateSessionTokens();
  const realUsed = Number(state.contextUsed) || 0;
  // 优先内核 done 帧报的真实 input_tokens；没有真实值才用估算，且估算也压不到真实值以下冒充满格。
  const used = Math.min(realUsed > 0 ? realUsed : Math.max(estimated, realUsed), windowTokens);
  const percentBase = compactionLine || windowTokens;
  const percent = Math.max(1, Math.min(100, Math.round((used / percentBase) * 100)));
  return { windowTokens, used, percent, compactionLine: percentBase, nativeWindow };
}

function loadSessionContextUsage(sessionId) {
  try {
    const all = JSON.parse(localStorage.getItem(CONTEXT_USAGE_KEY) || "{}");
    return Number(all[sessionId]) || 0;
  } catch {
    return 0;
  }
}

function saveSessionContextUsage(sessionId, used) {
  try {
    const all = JSON.parse(localStorage.getItem(CONTEXT_USAGE_KEY) || "{}");
    all[sessionId] = used;
    localStorage.setItem(CONTEXT_USAGE_KEY, JSON.stringify(all));
  } catch {}
}

// 耗时/token/速度按会话存 localStorage：手机浏览器刷新或切后台重开后，
// 内存 state 会清零，但历史消息还在，三项统计不该变成 --。
function loadTurnStats(sessionId) {
  try {
    const all = JSON.parse(localStorage.getItem(STATS_KEY) || "{}");
    return all[sessionId] || null;
  } catch { return null; }
}

function saveTurnStats(sessionId) {
  if (!sessionId) return;
  try {
    const all = JSON.parse(localStorage.getItem(STATS_KEY) || "{}");
    all[sessionId] = {
      speed: state.lastTokenSpeed || 0,
      waitMs: state.lastTurnWaitMs || 0,
      inTok: state.lastInputTokens || 0,
      outTok: state.lastOutputTokens || 0,
    };
    localStorage.setItem(STATS_KEY, JSON.stringify(all));
  } catch {}
}

function restoreTurnStats(sessionId) {
  const saved = loadTurnStats(sessionId);
  state.lastTokenSpeed = saved?.speed || 0;
  state.lastTurnWaitMs = saved?.waitMs || 0;
  state.lastInputTokens = saved?.inTok || 0;
  state.lastOutputTokens = saved?.outTok || 0;
}

function loadPending() {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) || "{}"); } catch { return {}; }
}

function savePending(sessionId, pending) {
  try {
    const all = loadPending();
    const hasBody = pending && (
      (pending.unconfirmed && pending.unconfirmed.length) ||
      (pending.messages && pending.messages.length) ||
      (pending.startedAt && pending.startedAt > 0)
    );
    if (hasBody) all[sessionId] = pending;
    else delete all[sessionId];
    localStorage.setItem(PENDING_KEY, JSON.stringify(all));
  } catch {}
}

function contextSheet() {
  const { windowTokens, used, percent, compactionLine, nativeWindow } = contextNumbers();
  // 百分比按压缩线算（到线内核自动压缩）；窗口显示模型原生上限。
  const windowTitle = nativeWindow && compactionLine && nativeWindow !== compactionLine
    ? `模型原生上限 ${formatTokensCompact(nativeWindow)}；到 ${formatTokensCompact(compactionLine)} 内核自动压缩历史`
    : "模型固定上下文上限，换个模型才会变；聊久了会满，满了内核自动压缩";
  return `
    <div class="context-backdrop show" id="context-backdrop"></div>
    <div class="context-sheet" id="context-sheet">
      <div class="context-head">
        <span>上下文</span>
        <button class="context-close" id="context-close" aria-label="关闭">×</button>
      </div>
      <div class="context-body">
        <div class="context-model">${escapeHtml(state.modelProvider || "当前模型")}</div>
        <div class="context-percent">${percent}%</div>
        <div class="context-summary">
          <div><span>已使用</span><strong>${formatTokensCompact(used)}</strong></div>
          <div><span>剩余</span><strong>${formatTokensCompact(Math.max(0, compactionLine - used))}</strong></div>
          <div title="${escapeHtml(windowTitle)}"><span>窗口</span><strong>${formatTokensCompact(windowTokens)}</strong></div>
        </div>
        <div class="context-bar"><i style="width:${percent}%"></i></div>
        <div class="context-speed-row"><span>本轮总耗时</span><strong id="context-wait">${(state.lastTurnWaitMs > 0 ? (state.lastTurnWaitMs / 1000).toFixed(1) + " 秒" : "--")}</strong></div>
        <div class="context-speed-row"><span>输入 / 输出 token</span><strong id="context-tokens">${state.lastOutputTokens > 0 ? (formatTokensCompact(state.lastInputTokens) + " / " + formatTokensCompact(state.lastOutputTokens)) : "--"}</strong></div>
        <div class="context-speed-row"><span>平均速度（端到端）</span><strong id="context-speed">${currentSpeedText()}</strong></div>
        <div class="context-updated">端到端 = 输出 token ÷ 本轮总耗时，含请求与预填充等待。本地模型走 CPU 时预填充占掉大部分时间，所以端到端速度会明显低于纯生成速度；云端模型快得多。上一轮结果会保留，刷新不丢。</div>
      </div>
    </div>`;
}

function applyDrawerState() {
  const layout = document.querySelector(".chat-layout");
  if (layout) layout.classList.toggle("drawer-open", state.sessionDrawerOpen);
  const toggle = document.getElementById("session-toggle");
  if (toggle) toggle.textContent = state.sessionDrawerOpen ? "»" : "«";
  const title = document.querySelector(".chat-toolbar .title");
  if (title && state.sessions.length) {
    const index = state.sessions.findIndex((s) => s.id === state.sessionId);
    title.textContent = index >= 0 ? sessionLabel(state.sessions[index], index) : "新会话";
  }
}

function toggleContextSheet(open) {
  state.contextOpen = open;
  const panel = document.querySelector(".chat-panel");
  if (!panel) return;
  panel.querySelector("#context-backdrop")?.remove();
  panel.querySelector("#context-sheet")?.remove();
  if (!open) return;
  panel.insertAdjacentHTML("beforeend", contextSheet());
  const close = document.getElementById("context-close");
  if (close) close.onclick = () => toggleContextSheet(false);
  const backdrop = document.getElementById("context-backdrop");
  if (backdrop) backdrop.onclick = () => toggleContextSheet(false);
  updateSpeedChip();
}

function refreshComposerControls() {
  const select = document.getElementById("model-select");
  if (select) { select.innerHTML = renderModelOptions(); select.value = state.modelProvider; }
  const thinking = document.getElementById("thinking-select");
  if (thinking) thinking.value = state.thinkingLevel;
  const autonomy = document.getElementById("autonomy-select");
  if (autonomy) autonomy.value = state.autonomyLevel;
}

function renderConversation() {
  const sessions = state.sessions;
  const activeId = state.sessionId || sessions[0]?.id || newSessionId();
  state.sessionId = activeId;
  localStorage.setItem(SESSION_KEY, activeId);
  const activeIndex = sessions.findIndex((session) => session.id === activeId);
  const activeLabel = activeIndex >= 0 ? sessionLabel(sessions[activeIndex], activeIndex) : "新会话";
  shell(`
    ${pageHead("对话", "默认打开上次会话，也可以新建会话")}
    <div class="chat-layout ${state.sessionDrawerOpen ? "drawer-open" : ""}">
      <div class="session-backdrop" id="session-backdrop"></div>
      <div class="card session-drawer" id="session-drawer">
        <div class="drawer-head">
          <span>会话</span>
          <button class="btn primary mini" id="new-session-btn">新建</button>
        </div>
        ${sessions.map((session, index) => `
          <div class="session-item ${session.id === activeId ? "active" : ""}" data-session="${escapeHtml(session.id)}">
            <div class="name" data-rename-session="${escapeHtml(session.id)}" title="点击改名">${escapeHtml(sessionLabel(session, index))}</div>
            <div class="meta">${escapeHtml(formatTime(session.updated_at || session.created_at))}</div>
            <div class="session-actions">
              <button class="btn danger mini" data-delete-session="${escapeHtml(session.id)}">删除</button>
            </div>
          </div>
        `).join("") || `<div class="empty">还没有历史会话</div>`}
      </div>
      <div class="card chat-panel">
        <div class="chat-toolbar">
          <button class="session-toggle inline" id="session-toggle" aria-label="切换会话列表">${state.sessionDrawerOpen ? "»" : "«"}</button>
          <div class="title">${escapeHtml(activeLabel)}</div>
          ${personaSelectHtml()}
          <div class="conn" id="team-btn" title="团队 / 后台任务" style="cursor:pointer"><span class="status-dot" id="conn-dot"></span><span id="conn-text">未连接</span> · 团队<span id="team-badge"></span></div>
        </div>
        <div class="messages" id="messages"></div>
        <div class="composer">
          <div class="upload-preview" id="upload-preview" hidden></div>
          <textarea id="message-input" placeholder="输入消息，Enter 发送，Shift+Enter 换行"></textarea>
          <div class="composer-bar">
            <input type="file" id="image-input" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
            <input type="file" id="file-input" accept=".txt,.md,.csv,.json,.log,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.py,.js,.ts,.html,.css,.xml,.yaml,.yml,.sh" hidden>
            <button class="composer-icon" id="upload-file-btn" title="添加附件">+</button>
            <div class="upload-menu" id="upload-menu" hidden>
              <button class="upload-menu-item" data-upload-menu="image"><span class="um-icon">🖼</span><span>上传图片</span></button>
              <button class="upload-menu-item" data-upload-menu="file"><span class="um-icon">📄</span><span>上传文件</span></button>
            </div>
            <button class="composer-chip" id="context-btn" title="上下文">${contextNumbers().percent}%</button>
            <select id="model-select" class="composer-select model-select" title="模型">${renderModelOptions()}</select>
            <select id="thinking-select" class="composer-select" title="思考程度">${THINKING_LEVELS.map(([value, label]) => `<option value="${value}" ${value === state.thinkingLevel ? "selected" : ""}>${label}</option>`).join("")}</select>
            <select id="autonomy-select" class="composer-select" title="权限">${AUTONOMY_LEVELS.map(([value, label, tip]) => `<option value="${value}" title="${escapeHtml(tip || label)}" ${value === state.autonomyLevel ? "selected" : ""}>${label}</option>`).join("")}</select>
            <span class="upload-hint" id="upload-status"></span>
            <button class="send-round" id="send-stop-btn" title="发送 / 叫停">↑</button>
          </div>
        </div>
        ${state.contextOpen ? contextSheet() : ""}
      </div>
    </div>`);
  document.getElementById("session-toggle").onclick = () => {
    state.sessionDrawerOpen = !state.sessionDrawerOpen;
    applyDrawerState();
  };
  const personaSelect = document.getElementById("persona-select");
  if (personaSelect) {
    personaSelect.onchange = async () => {
      const id = personaSelect.value;
      const sessionId = state.sessionId;
      try {
        await api("/auth/session-persona", { method: "POST", body: { id: sessionId, persona: id } });
        if (id) state.sessionPersonas[sessionId] = id;
        else delete state.sessionPersonas[sessionId];
        appendMessage("system", id
          ? `已切换人设：${state.personas[id]?.title || id}，下一条消息生效。`
          : "已切回默认人设，下一条消息生效。");
      } catch (error) {
        appendMessage("system", `切换人设失败：${error.message}`);
        renderConversation();
      }
    };
  }
  document.getElementById("session-backdrop").onclick = () => {
    state.sessionDrawerOpen = false;
    applyDrawerState();
  };
  document.querySelectorAll(".session-item").forEach((item) => {
    item.onclick = async (event) => {
      if (event.target.closest("[data-delete-session]")) return;
      if (event.target.closest("[data-rename-session]")) return;
      state.sessionId = item.dataset.session;
      state.sessionDrawerOpen = false;
      localStorage.setItem(SESSION_KEY, state.sessionId);
      document.querySelectorAll(".session-item").forEach((el) => el.classList.toggle("active", el.dataset.session === state.sessionId));
      applyDrawerState();
      state.messages = await loadSessionView(state.sessionId);
      renderMessages();
      disconnect();
      connectChat();
    };
  });
  document.querySelectorAll("[data-rename-session]").forEach((button) => {
    button.onclick = async (event) => {
      event.stopPropagation();
      const id = button.dataset.renameSession;
      const session = state.sessions.find((s) => s.id === id) || {};
      const current = String((state.sessionNames || {})[id] || "").trim()
        || String(session.name || "").trim();
      const name = (prompt("给这个会话起个名字（留空恢复默认）", current) || "").trim();
      if (name === current) return;
      try {
        await api("/auth/session-names", { method: "POST", body: { id, name } });
        if (name) state.sessionNames[id] = name;
        else delete state.sessionNames[id];
        renderConversation();
      } catch (error) {
        alert(`改名失败：${error.message}`);
      }
    };
  });
  document.querySelectorAll("[data-delete-session]").forEach((button) => {
    button.onclick = async (event) => {
      event.stopPropagation();
      if (!confirm("删除这个会话？")) return;
      const id = button.dataset.deleteSession;
      // 删除也必须用完整 session_key（同 loadSessionMessages 的撞名问题）
      const delKey = (state.sessions.find((s) => s.id === id) || {}).apiKey || id;
      try {
        await api(`/api/sessions/${encodeURIComponent(delKey)}`, { method: "DELETE" });
        const index = state.sessions.findIndex((session) => session.id === id);
        if (index >= 0) state.sessions.splice(index, 1);
        if (state.sessionId === id) {
          state.sessionId = state.sessions[0]?.id || "";
          if (state.sessionId) localStorage.setItem(SESSION_KEY, state.sessionId);
          else localStorage.removeItem(SESSION_KEY);
        }
        // 删光所有会话后自动开新会话，输入框不用先点「新建」就能直接发消息
        if (!state.sessionId) {
          state.sessionId = newSessionId();
          localStorage.setItem(SESSION_KEY, state.sessionId);
          const titleEl = document.querySelector(".chat-toolbar .title");
          if (titleEl) titleEl.textContent = "新会话";
        }
        button.closest(".session-item")?.remove();
        applyDrawerState();
        state.messages = await loadSessionView(state.sessionId);
        renderMessages();
        disconnect();
        connectChat();
      } catch (error) { alert(error.message); }
    };
  });
  document.getElementById("new-session-btn").onclick = async () => {
    state.sessionId = newSessionId();
    state.sessionDrawerOpen = false;
    localStorage.setItem(SESSION_KEY, state.sessionId);
    document.querySelectorAll(".session-item").forEach((el) => el.classList.remove("active"));
    applyDrawerState();
    state.messages = await loadSessionView(state.sessionId);
    renderMessages();
    disconnect();
    connectChat();
  };
  document.getElementById("model-select").onchange = async (event) => {
    const value = event.target.value;
    if (!value) return;
    try {
      await writeChatSetting(`agents.${state.agent}.model_provider`, value);
      // 两个内置 agent 都会经对话页发消息，只改当前 agent 会出现「选了 Q3-8B
      // 但另一个 agent 还在用云端 / 假 key」的矛盾状态，这里保持同步。
      const others = (state.agents || []).map((agent) => agent.alias).filter((alias) => alias && alias !== state.agent);
      for (const alias of others) await writeChatSetting(`agents.${alias}.model_provider`, value).catch(() => {});
      state.modelProvider = value;
      disconnect();
      connectChat();
    } catch (error) {
      appendMessage("system", `模型切换失败：${error.message}`);
      event.target.value = state.modelProvider;
    }
  };
  document.getElementById("thinking-select").onchange = async (event) => {
    const value = event.target.value;
    try {
      await writeChatSetting(`runtime_profiles.${state.runtimeProfile}.thinking.default_level`, value);
      state.thinkingLevel = value;
    } catch (error) {
      appendMessage("system", `思考程度切换失败：${error.message}`);
      event.target.value = state.thinkingLevel;
    }
  };
  document.getElementById("autonomy-select").onchange = async (event) => {
    const value = event.target.value;
    try {
      // 写之前重读一次 risk_profile，避免启动时缓存的 default 和当前 agent 不一致
      const fresh = await api(`/auth/models/status?agent=${encodeURIComponent(state.agent)}`).catch(() => null);
      const rp = String(fresh?.chat?.risk_profile || state.riskProfile || "default");
      state.riskProfile = rp;
      if (fresh?.chat) {
        state.autoApprove = parseStrArray(fresh.chat.auto_approve);
        state.allowedCommands = parseStrArray(fresh.chat.allowed_commands);
      }
      await applyAutonomyPreset(rp, value);
      state.autonomyLevel = value;
      const label = autonomyLabel(value);
      const tips = {
        readonly: "只读档：不执行写操作与命令。",
        supervised: "监督档：常用命令与工具已放行，其余需审批。",
        full: "全权限：常用命令与工具已全部放行，免审批，无需逐条授权。",
      };
      appendMessage("system", `权限已切换为「${label}」。${tips[value] || ""}`);
    } catch (error) {
      appendMessage("system", `权限切换失败：${error.message}`);
      event.target.value = state.autonomyLevel;
    }
  };
  const bindContextClose = () => {
    const close = document.getElementById("context-close");
    if (close) close.onclick = () => toggleContextSheet(false);
    const backdrop = document.getElementById("context-backdrop");
    if (backdrop) backdrop.onclick = () => toggleContextSheet(false);
  };
  document.getElementById("context-btn").onclick = () => toggleContextSheet(true);
  bindContextClose();
  const uploadMenu = document.getElementById("upload-menu");
  const uploadBtn = document.getElementById("upload-file-btn");
  const closeUploadMenu = () => { uploadMenu.hidden = true; };
  uploadBtn.onclick = (event) => {
    event.stopPropagation();
    uploadMenu.hidden = !uploadMenu.hidden;
  };
  uploadMenu.querySelectorAll(".upload-menu-item").forEach((item) => {
    item.onclick = (event) => {
      event.stopPropagation();
      closeUploadMenu();
      const action = item.dataset.uploadMenu;
      if (action === "image") document.getElementById("image-input").click();
      else if (action === "file") document.getElementById("file-input").click();
    };
  });
  document.getElementById("image-input").onchange = uploadAttachment;
  document.getElementById("file-input").onchange = uploadAttachment;
  const uploadPreview = document.getElementById("upload-preview");
  if (uploadPreview) {
    uploadPreview.onclick = (event) => {
      const btn = event.target.closest("[data-remove-upload]");
      if (!btn) return;
      event.stopPropagation();
      removePendingUpload(btn.dataset.removeUpload);
    };
    renderUploadPreview();
  }
  const sendStop = document.getElementById("send-stop-btn");
  if (sendStop) {
    sendStop.onclick = () => {
      if (state.busy) abortSession(); else sendMessage();
    };
  }
  const input = document.getElementById("message-input");
  input.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  };
  renderMessages();
  connectChat();
  resumeInFlightTurn();
}

// 刷新/切回浏览器时，如果上一次提问还没拿到回复，把「回合进行中」状态接回来：
// 重新开轮询，等内核把回复写库后补进界面。否则刷新一次就永远看不到这条回复。
async function resumeInFlightTurn() {
  if (!state.sessionId || state.syncTimer) return;
  const last = state.messages.at(-1);
  if (!last || last.role !== "user") return;
  const pending = (loadPending()[state.sessionId] || {});
  // 老版本 pending 没存 startedAt，用当前时间兜底（轮询拿到回复就结束，拿不到 10 分钟超时）。
  const startedAt = Number(pending.startedAt || 0) || Date.now();
  if (Date.now() - startedAt > 30 * 60 * 1000) return;
  let running = true;
  try {
    const st = await api(`/api/sessions/${encodeURIComponent((state.sessions.find((s) => s.id === state.sessionId) || {}).apiKey || state.sessionId)}/state`);
    running = String(st?.state || "").toLowerCase() === "running";
  } catch { running = true; }
  if (state.syncTimer) return;
  state.turnStartedAt = startedAt;
  state.turnFirstTokenAt = 0;
  state.turnOutputTokens = 0;
  state.syncTicks = 0;
  setBusy(true);
  setThinking(true);
  if (state.turnTimer) clearInterval(state.turnTimer);
  state.turnTimer = setInterval(() => { updateSpeedChip(); tickThinking(); }, 500);
  state.syncTimer = setInterval(() => syncMissedReply().catch(() => {}), 3000);
  await syncMissedReply().catch(() => {});
  if (running) return;
  // 内核已空闲，但回复可能刚写完库，给一次补抓的机会再判失败。
  setTimeout(async () => {
    if (!state.busy || !state.syncTimer) return;
    await syncMissedReply().catch(() => {});
    if (!state.busy || !state.syncTimer) return;
    clearInterval(state.syncTimer);
    state.syncTimer = null;
    if (state.turnTimer) { clearInterval(state.turnTimer); state.turnTimer = null; }
    state.streamingIndex = null;
    setThinking(false);
    setBusy(false);
    appendMessage("system", "上一条提问没有收到回复（服务已空闲），可以重新发送。");
  }, 3000);
}

function parseMessageContent(content) {
  const blocks = [];
  const re = /```([^\n`]*)\r?\n([\s\S]*?)```/g;
  let match;
  while ((match = re.exec(content)) !== null) {
    blocks.push({ start: match.index, end: re.lastIndex, lang: match[1].trim(), code: match[2].replace(/\r?\n$/, "") });
  }
  return blocks;
}

function renderInline(text) {
  const imgRe = /\[(IMAGE|DOCUMENT):([^\]]+)\]/g;
  let html = "";
  let last = 0;
  let match;
  while ((match = imgRe.exec(text)) !== null) {
    if (match.index > last) html += escapeHtml(text.slice(last, match.index));
    const kind = match[1];
    const p = match[2].trim();
    const ext = (p.split(".").pop() || "").toLowerCase();
    if (kind === "IMAGE" && p.startsWith("/") && ["jpg", "jpeg", "png", "gif", "webp", "bmp"].includes(ext)) {
      html += `<img class="msg-img" src="/auth/media?path=${encodeURIComponent(p)}" alt="图片" loading="lazy">`;
    } else if (kind === "DOCUMENT") {
      // 文档附件：显示成一张附件卡片，别把裸绝对路径甩给用户看。
      const name = p.split("/").pop() || "附件";
      html += `<span class="msg-file" title="${escapeHtml(p)}">📄 ${escapeHtml(name)}</span>`;
    } else {
      html += escapeHtml(match[0]);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) html += escapeHtml(text.slice(last));
  return html;
}

// 模型偶尔把工具调用的原始 JSON / 安全策略报错复述进正文。
// 只在渲染层剥掉这些内部过程，不动存储（复制按钮和历史同步仍用原文）。
function stripInternalToolNoise(raw) {
  let out = String(raw ?? "");
  out = out.replace(/^[ \t]*\{[^\n]*\}[ \t]*$/gm, (line) =>
    /tool_calls|reasoning_content|tool_call_id|call_[a-f0-9]{6,}|"arguments"|"function"/.test(line) ? "" : line);
  out = out.replace(/^[ \t]*(?:Error:\s*)?(?:Path |Command )?(?:blocked|not allowed) by security policy[^\n]*$/gim, "");
  out = out.replace(/^[ \t]*"(?:tool_calls|reasoning_content|tool_call_id|function|arguments)"[ \t]*:[^\n]*$/gm, "");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function renderMessageContent(content, msgIndex) {
  content = stripInternalToolNoise(content);
  content = parseQqFaces(content);
  const blocks = parseMessageContent(content);
  let html = "";
  let last = 0;
  blocks.forEach((block, blockIndex) => {
    if (block.start > last) html += renderInline(content.slice(last, block.start));
    html += `<div class="code-block"><div class="code-head"><span>${escapeHtml(block.lang || "代码")}</span><button class="code-copy" data-code-copy="${msgIndex}:${blockIndex}">复制</button></div><pre><code>${escapeHtml(block.code)}</code></pre></div>`;
    last = block.end;
  });
  if (last < content.length) html += renderInline(content.slice(last));
  return html;
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch {}
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch { return false; }
}

async function copyIntoButton(text, button) {
  const ok = await copyText(text);
  const previous = button.textContent;
  button.textContent = ok ? "已复制" : "复制失败";
  setTimeout(() => { if (button.isConnected) button.textContent = previous; }, 1400);
}

function bindMessageActions(root) {
  root.querySelectorAll("[data-msg-copy]").forEach((button) => {
    button.onclick = () => copyIntoButton(state.messages[Number(button.dataset.msgCopy)]?.content || "", button);
  });
  root.querySelectorAll("[data-msg-full]").forEach((button) => {
    button.onclick = () => openFullView(Number(button.dataset.msgFull));
  });
  root.querySelectorAll("[data-code-copy]").forEach((button) => {
    button.onclick = () => {
      const [messageIndex, blockIndex] = button.dataset.codeCopy.split(":").map(Number);
      const code = parseMessageContent(state.messages[messageIndex]?.content || "")[blockIndex]?.code || "";
      copyIntoButton(code, button);
    };
  });
  root.querySelectorAll("[data-approval]").forEach((button) => {
    button.onclick = () => {
      const [messageIndex, decision] = button.dataset.approval.split(":");
      resolveApproval(Number(messageIndex), decision);
    };
  });
  root.querySelectorAll("[data-perm-req]").forEach((button) => {
    button.onclick = () => {
      const message = state.messages[Number(button.dataset.permReq)] || {};
      openPermissionRequest({
        tool: message.tool || "",
        summary: message.arguments_summary || message.command || "",
        reason: message.resolved || message.reason || "deny",
      });
    };
  });
  root.querySelectorAll("[data-perm-act]").forEach((button) => {
    button.onclick = () => runPermissionAction(button.dataset.permAct, button.dataset.permTool || "", button.dataset.permArg || "");
  });
}

// ── 申请权限 ──────────────────────────────────────────────
// 拒绝/超时/策略拦截后的统一入口：提权、加白、始终允许，都写回当前 risk_profile。
function showPermNotice({ reason, tool, summary }) {
  const toolKey = String(tool || "").toLowerCase();
  const toolName = APPROVAL_TOOL_NAMES[toolKey] || tool || "该操作";
  const described = describeApprovalArgs(toolKey, summary);
  const policyCmd = String(summary || "").match(/security policy:\s*(.+)$/i)?.[1]?.trim() || "";
  const cmdLine = policyCmd
    || described.lines.find((line) => /命令/.test(line))?.replace(/^要运行的命令：/, "")
    || (typeof summary === "string" && summary.length < 200 ? summary.trim() : "");
  const reasonText = reason === "deny"
    ? "你拒绝了这次审批。"
    : reason === "timeout"
      ? "审批超时，内核已自动拒绝。"
      : reason === "stale"
        ? "连接中断，审批请求已失效。"
        : reason === "policy"
          ? "命令不在允许清单内，策略拦截（审批通过也拦）。"
          : "这次调用没有执行。";
  // 同一工具+同一原因的 notice 不重复堆（tool_result 可能在 done 前后各来一次语义重叠）。
  const dup = state.messages.some((m) =>
    m.role === "perm_notice" && m.reason === reason && m.tool === (toolKey || tool || "")
    && Date.now() - (m.at || 0) < 8000);
  if (dup) return -1;
  const index = state.messages.length;
  state.messages.push({
    role: "perm_notice",
    content: `${reasonText}${toolName ? `（${toolName}）` : ""}${cmdLine ? `\n${cmdLine}` : ""}`,
    tool: toolKey || tool || "",
    arguments_summary: String(summary || cmdLine || ""),
    command: cmdLine,
    reason,
    at: Date.now(),
  });
  renderMessages();
  return index;
}

function openPermissionRequest({ tool, summary, reason }) {
  document.getElementById("perm-req-overlay")?.remove();
  const toolKey = String(tool || "").toLowerCase();
  const toolName = APPROVAL_TOOL_NAMES[toolKey] || tool || "工具";
  const described = describeApprovalArgs(toolKey, summary);
  const policyCmd = String(summary || "").match(/security policy:\s*(.+)$/i)?.[1]?.trim() || "";
  const cmdRaw = policyCmd
    || described.lines.find((line) => line.includes("："))?.split("：").slice(1).join("：")
    || (toolKey === "shell" || toolKey === "bash" || toolKey === "exec" ? String(summary || "").trim().slice(0, 200) : "");
  const overlay = document.createElement("div");
  overlay.id = "perm-req-overlay";
  overlay.className = "msg-full-overlay";
  overlay.innerHTML = `
    <div class="msg-full perm-req-panel">
      <div class="msg-full-head"><span>申请权限</span>
        <div class="msg-full-head-actions"><button class="btn" id="perm-req-close">关闭</button></div>
      </div>
      <div class="msg-full-body">
        <p>当前档位：<b>${escapeHtml(autonomyLabel())}</b>（${escapeHtml(state.riskProfile)}）</p>
        <p>目标：${escapeHtml(toolName)}</p>
        ${cmdRaw ? `<pre class="approval-summary">${escapeHtml(cmdRaw)}</pre>` : ""}
        <p class="approval-hint">全权限档会预置常用命令与工具，无需逐条授权；被策略拦时用「加入允许清单」。</p>
        <div class="approval-actions approval-actions-stacked">
          <button class="approval-btn primary" data-perm-act="always" data-perm-tool="${escapeHtml(toolKey || tool || "")}">始终允许该工具（写入配置）</button>
          ${toolKey === "shell" || toolKey === "bash" || toolKey === "exec"
            ? `<button class="approval-btn" data-perm-act="allow-cmd" data-perm-arg="${escapeHtml(cmdRaw)}">把该命令加入允许清单</button>` : ""}
          <button class="approval-btn" data-perm-act="full">切换到全权限档</button>
          <button class="approval-btn" data-perm-act="focus-level">打开权限档位下拉</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector("#perm-req-close").onclick = () => overlay.remove();
  overlay.onclick = (event) => { if (event.target === overlay) overlay.remove(); };
  bindMessageActions(overlay);
}

async function runPermissionAction(action, tool, arg) {
  try {
    if (action === "always") {
      await persistAlwaysAllow(tool);
      document.getElementById("perm-req-overlay")?.remove();
      appendMessage("system", `已将「${APPROVAL_TOOL_NAMES[String(tool).toLowerCase()] || tool}」写入始终允许。`);
      return;
    }
    if (action === "allow-cmd") {
      await persistAllowCommand(arg);
      document.getElementById("perm-req-overlay")?.remove();
      appendMessage("system", `已把命令主词加入允许清单：${parseStrArray(state.allowedCommands).slice(-3).join("、")}。`);
      return;
    }
    if (action === "full") {
      await applyAutonomyPreset(state.riskProfile, "full");
      state.autonomyLevel = "full";
      const sel = document.getElementById("autonomy-select");
      if (sel) sel.value = "full";
      document.getElementById("perm-req-overlay")?.remove();
      appendMessage("system", "权限已切换为「全权限」。常用命令与工具已全部放行，免审批，无需逐条授权。");
      return;
    }
    if (action === "focus-level") {
      document.getElementById("perm-req-overlay")?.remove();
      const sel = document.getElementById("autonomy-select");
      if (sel) {
        sel.scrollIntoView({ block: "center", behavior: "smooth" });
        sel.focus();
      }
      return;
    }
  } catch (error) {
    appendMessage("system", `申请权限失败：${error.message || error}`);
  }
}

// 内核在 supervised/只读档下遇到需要审批的工具调用会发 approval_request，
// 然后原地等 120 秒（WS_APPROVAL_TIMEOUT_SECS）；没人回 approval_response
// 就自动拒绝。之前这里只当系统消息显示，所以工具调用会一直挂着。
function showApprovalRequest(data) {
  const requestId = String(data.request_id || "");
  if (!requestId) {
    appendMessage("system", data.arguments_summary || "收到审批请求但缺少 request_id");
    return;
  }
  // 同一 request_id 只渲染一次（重连或内核重发时）。
  const existing = state.messages.findIndex((m) => m.role === "approval" && m.requestId === requestId);
  if (existing >= 0) return;
  state.thinking = false;
  finishTyping();
  const index = state.messages.length;
  state.messages.push({
    role: "approval",
    requestId,
    tool: String(data.tool || data.tool_name || ""),
    arguments_summary: String(data.arguments_summary || ""),
    timeoutSecs: Number(data.timeout_secs || 0),
    receivedAt: Date.now(),
    resolved: "",
  });
  state.pendingApproval = index;
  renderMessages();
  startApprovalTicker();
  if (state.busy) setThinking(false);
}

function startApprovalTicker() {
  if (state.approvalTimer) clearInterval(state.approvalTimer);
  state.approvalTimer = setInterval(() => {
    const index = state.pendingApproval;
    if (index === null || index === undefined) { clearInterval(state.approvalTimer); state.approvalTimer = null; return; }
    const message = state.messages[index];
    if (!message || message.resolved) { clearInterval(state.approvalTimer); state.approvalTimer = null; return; }
    const elapsed = (Date.now() - message.receivedAt) / 1000;
    // 内核到点自动拒绝，界面同步收卡片，避免留下点了没反应的死按钮。
    if (message.timeoutSecs > 0 && elapsed >= message.timeoutSecs + 1) {
      message.resolved = "timeout";
      state.pendingApproval = null;
      clearInterval(state.approvalTimer);
      state.approvalTimer = null;
      // 内核超时后会自己往下走（拒绝后继续生成），把「思考中」接回来。
      if (state.busy) setThinking(true);
      renderMessages();
      return;
    }
    // 只改倒计时文字，不整块重渲染：否则每秒都会把列表拽回底部。
    const label = document.querySelector(`[data-approval-timer="${index}"]`);
    if (label && message.timeoutSecs > 0) {
      label.textContent = `${Math.max(0, Math.round(message.timeoutSecs - elapsed))} 秒后自动拒绝`;
    }
  }, 1000);
}

function settlePendingApproval(reason) {
  if (state.approvalTimer) { clearInterval(state.approvalTimer); state.approvalTimer = null; }
  const index = state.pendingApproval;
  state.pendingApproval = null;
  if (index === null || index === undefined) return;
  const message = state.messages[index];
  if (!message || message.role !== "approval" || message.resolved) return;
  message.resolved = reason;
  renderMessages();
}

function resolveApproval(index, decision) {
  const message = state.messages[index];
  if (!message || message.role !== "approval" || message.resolved) return;
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    appendMessage("system", "连接已断开，无法回答这次审批，请重新发送指令。");
    return;
  }
  state.ws.send(JSON.stringify({
    type: "approval_response",
    request_id: message.requestId,
    decision,
  }));
  message.resolved = decision;
  if (state.pendingApproval === index) state.pendingApproval = null;
  if (state.approvalTimer) { clearInterval(state.approvalTimer); state.approvalTimer = null; }
  // 始终允许要落盘，否则 reload/重启后 session_allowlist 清空又要问一遍。
  if (decision === "always" && message.tool) {
    persistAlwaysAllow(message.tool).then(() => {
      appendMessage("system", `已把「${APPROVAL_TOOL_NAMES[(message.tool || "").toLowerCase()] || message.tool}」加入始终允许，重启后仍生效。`);
    }).catch((error) => {
      appendMessage("system", `始终允许已记在本会话，但写入配置失败：${error.message || error}`);
    });
  }
  // 无论允许还是拒绝，内核都要接着生成一段回复；把「思考中」接回来，
  // 别让人以为点完按钮就没下文了。
  if (state.busy) setThinking(true);
  renderMessages();
  // 拒绝/超时后给「申请权限」入口，不用自己翻设置。
  if (decision === "deny" || decision === "timeout" || decision === "stale") {
    queueMicrotask(() => showPermNotice({
      reason: decision === "deny" ? "deny" : decision,
      tool: message.tool,
      summary: message.arguments_summary || "",
    }));
  }
}

function openFullView(index) {
  const message = state.messages[index];
  if (!message) return;
  document.getElementById("msg-full-overlay")?.remove();
  const overlay = document.createElement("div");
  overlay.className = "msg-full-overlay";
  overlay.id = "msg-full-overlay";
  overlay.innerHTML = `
    <div class="msg-full">
      <div class="msg-full-head">
        <span>消息全文</span>
        <div class="msg-full-head-actions">
          <button class="btn" id="msg-full-copy">复制全文</button>
          <button class="btn" id="msg-full-close">关闭</button>
        </div>
      </div>
      <div class="msg-full-body">${renderMessageContent(displayContent(message), index)}</div>
    </div>`;
  document.body.appendChild(overlay);
  document.getElementById("msg-full-close").onclick = () => overlay.remove();
  overlay.onclick = (event) => { if (event.target === overlay) overlay.remove(); };
  document.getElementById("msg-full-copy").onclick = (event) => copyIntoButton(message.content, event.currentTarget);
  bindMessageActions(overlay);
}

const APPROVAL_LABELS = { approve: "已允许一次", always: "已设为始终允许", deny: "已拒绝", timeout: "已超时（内核自动拒绝）", stale: "连接已断开，请求失效" };

// 内核审批事件的 tool 名和参数都是英文原文，这里翻成能看懂的中文说明。
const APPROVAL_TOOL_NAMES = {
  shell: "执行命令",
  bash: "执行命令",
  exec: "执行命令",
  process: "运行程序",
  file_read: "读取文件",
  read_file: "读取文件",
  read: "读取文件",
  file_write: "写入文件",
  write_file: "写入文件",
  write: "写入文件",
  edit_file: "编辑文件",
  patch: "编辑文件",
  fs_list: "列出目录",
  list_dir: "列出目录",
  fs_search: "搜索文件",
  grep: "搜索文件",
  glob: "搜索文件",
  http_request: "访问网络地址",
  fetch: "访问网络地址",
  web_fetch: "访问网络地址",
  browser: "操作浏览器",
  web_search: "联网搜索",
  memory_write: "写入记忆",
  memory_search: "搜索记忆",
  delegate: "委派子任务",
  cron: "管理定时任务",
};

// arguments_summary 有三种形态，都得能翻成人话：
//   1) JSON 字符串：{"command":"cat ..."}
//   2) 内核自造的「键: 值」串：approved: false, command: cat SOUL.md; pwd; ls
//   3) 自由文本（多半就是命令本身）
function describeApprovalArgs(tool, summary) {
  const raw = String(summary || "").trim();
  if (!raw) return { title: "", lines: [] };
  let obj = null;
  if (raw.startsWith("{")) {
    try { obj = JSON.parse(raw); } catch { obj = null; }
  }
  const lines = [];
  const FIELD_LABELS = {
    command: "要运行的命令",
    cmd: "要运行的命令",
    path: "目标路径",
    file_path: "目标文件",
    cwd: "工作目录",
    url: "访问地址",
    pattern: "匹配内容",
    query: "查询内容",
    content: "写入内容",
    old_string: "原内容",
    new_string: "改为",
    timeout_secs: "超时时间（秒）",
    timeout: "超时时间（秒）",
    tool: "要调用的工具",
    tool_name: "要调用的工具",
    reason: "原因",
    risk: "风险等级",
    risk_level: "风险等级",
    description: "说明",
  };
  if (obj && typeof obj === "object") {
    for (const [key, value] of Object.entries(obj)) {
      if (value === null || value === undefined || value === "") continue;
      const label = FIELD_LABELS[key] || key;
      lines.push(`${label}：${typeof value === "string" ? value : JSON.stringify(value)}`);
    }
    if (lines.length) return { title: "", lines };
  }
  // 形态 2：内核的「键: 值, 键: 值」摘要。
  // approved 是内核给出的审批标记，不是客户要看的参数，单独翻成一句人话放在最前面。
  const kv = parseKeyValueSummary(raw);
  if (kv) {
    const { pairs, rest } = kv;
    const out = [];
    const approved = pairs.find(([k]) => k === "approved");
    if (approved) {
      const truthy = /^(true|yes|1)$/i.test(approved[1]);
      out.push(truthy ? "这项操作已被标记为自动批准" : "这项操作需要你点头才能继续");
    }
    for (const [key, value] of pairs) {
      if (key === "approved") continue;
      const label = FIELD_LABELS[key] || FIELD_LABELS[key.replace(/_args$/, "")] || key;
      out.push(`${label}：${value}`);
    }
    // 剩下的自由文本（命令里带逗号时会被截断）单独补一行，避免把命令显示残缺。
    if (rest) out.push(rest);
    if (out.length) return { title: "", lines: out };
  }
  // shell 工具但摘要不是 JSON：整个摘要大概率就是命令本身
  if ((tool === "shell" || tool === "bash" || tool === "exec") && !/[a-zA-Z]{4,}\s*[:：]/.test(raw)) {
    return { title: "", lines: [`要运行的命令：${raw}`] };
  }
  return { title: raw, lines: [] };
}

// 解析内核的「键: 值」摘要：approved: false, command: cat SOUL.md; pwd; ls
// 规则：只认小写开头的已知键名（键里可含下划线），值吃到下一个「, 键名: 」之前。
// 这样命令里的逗号不会把后半截误当成新键。
const SUMMARY_KEYS = new Set([
  "approved", "command", "cmd", "path", "file_path", "cwd", "url", "pattern", "query",
  "content", "old_string", "new_string", "timeout", "timeout_secs", "reason", "risk",
  "risk_level", "tool", "tool_name", "description",
]);
function parseKeyValueSummary(raw) {
  const text = String(raw || "");
  const re = /(?:^|,\s*)([a-z][a-z0-9_]*)\s*:\s*/g;
  const marks = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    if (!SUMMARY_KEYS.has(m[1])) continue;
    const keyStart = m.index + m[0].indexOf(m[1]);
    // 键必须出现在摘要开头或逗号之后，不能是命令中间冒出来的词（如 "echo hi: there"）
    if (keyStart > 0 && text[keyStart - 1] !== "," && !/\s/.test(text[keyStart - 1])) continue;
    marks.push({ key: m[1], keyStart, valueStart: m.index + m[0].length });
  }
  if (!marks.length) return null;
  const pairs = [];
  for (let i = 0; i < marks.length; i += 1) {
    const end = i + 1 < marks.length ? marks[i + 1].keyStart : text.length;
    const value = text.slice(marks[i].valueStart, end).replace(/[\s,]+$/, "");
    if (!value) continue;
    pairs.push([marks[i].key, value]);
  }
  if (!pairs.length) return null;
  // 第一个键之前的内容是自由文本前缀（很少见）
  const prefix = text.slice(0, marks[0].keyStart).replace(/[\s,]+$/, "");
  return { pairs, rest: prefix };
}

function renderApprovalCard(message, index) {
  const toolKey = (message.tool || "").toLowerCase();
  const toolName = APPROVAL_TOOL_NAMES[toolKey] || message.tool || "工具";
  const described = describeApprovalArgs(toolKey, message.arguments_summary);
  const resolved = message.resolved || "";
  const live = !resolved && state.pendingApproval === index;
  let countdown = "";
  if (live && message.timeoutSecs > 0 && message.receivedAt) {
    const left = Math.max(0, Math.round(message.timeoutSecs - (Date.now() - message.receivedAt) / 1000));
    countdown = `<span class="approval-countdown" data-approval-timer="${index}">${left} 秒后自动拒绝</span>`;
  }
  const levelTag = `<span class="perm-badge" title="当前权限档位">${escapeHtml(autonomyLabel())}</span>`;
  const needPerm = !live && ["deny", "timeout", "stale"].includes(resolved);
  const buttons = live
    ? `<div class="approval-actions">
        <button class="approval-btn primary" data-approval="${index}:approve">允许一次</button>
        <button class="approval-btn" data-approval="${index}:always">始终允许</button>
        <button class="approval-btn danger" data-approval="${index}:deny">拒绝</button>
        ${countdown}
      </div>`
    : `<div class="approval-result ${resolved === "deny" || resolved === "timeout" ? "deny" : "ok"}">${escapeHtml(APPROVAL_LABELS[resolved] || "")}
        ${needPerm ? `<button class="approval-btn perm-again" data-perm-req="${index}">申请权限</button>` : ""}
      </div>`;
  const summaryBlock = described.lines.length
    ? `<pre class="approval-summary">${escapeHtml(described.lines.join("\n"))}</pre>`
    : described.title
      ? `<pre class="approval-summary">${escapeHtml(described.title)}</pre>`
      : "";
  const allowHint = live && toolKey === "shell"
    ? `<div class="approval-hint">当前档位 ${escapeHtml(autonomyLabel())}；即使允许，命令也必须在允许清单内（现 ${state.allowedCommands.length || 0} 条）。</div>`
    : "";
  const qqHint = live
    ? `<div class="approval-hint">也可在 QQ 回复 <b>1</b>=允许 <b>2</b>=拒绝 <b>3</b>=永久允许</div>`
    : "";
  return `
    <div class="msg approval${live ? " live" : " settled"}">
      <div class="role">需要你确认 ${levelTag}</div>
      <div class="approval-head">小满想<b>${escapeHtml(toolName)}</b></div>
      ${summaryBlock}
      ${allowHint}
      ${qqHint}
      ${buttons}
    </div>`;
}

// 内核落库的 user 消息自带 [CURRENT DATE & TIME: ...] 前缀，气泡里只显示正文。
// 只在渲染层剥，不动存储（syncMissedReply 靠原文匹配库内容）。
function displayContent(message) {
  const raw = String(message.content ?? "");
  if (message.role !== "user") return raw;
  // 人设块在正文最前面（内核 WS 没有 system 角色可插，只能拼在正文里）。
  // 同样只在渲染层剥——库里的原文留着，落库内容才是内核真正看到的。
  const withoutPersona = stripPersonaBlock(raw);
  return withoutPersona.replace(/^\s*\[(?:CURRENT DATE[^\]]*|\d{4}-\d{2}-\d{2}[^\]]*)\]\s*\n*/i, "");
}

function renderMessages() {
  const box = document.getElementById("messages");
  if (!box) return;
  const items = state.messages.map((message, index) => {
    if (message.role === "approval") return renderApprovalCard(message, index);
    if (message.role === "perm_notice") {
      return `
    <div class="msg perm_notice">
      <div class="msg-body">${escapeHtml(message.content || "")}</div>
      <div class="msg-actions">
        <button class="msg-act perm-again" data-perm-req="${index}">申请权限</button>
      </div>
    </div>`;
    }
    const typing = state.typing && state.typing.index === index;
    const content = typing ? message.content.slice(0, state.typing.shown) : displayContent(message);
    return `
    <div class="msg ${escapeHtml(message.role)}${typing ? " streaming" : ""}">
      <div class="msg-body">${message.role === "system" ? escapeHtml(content) : renderMessageContent(content, index)}</div>
      ${typing ? "" : `<div class="msg-actions"><button class="msg-act" data-msg-copy="${index}" title="复制整条">复制</button><button class="msg-act" data-msg-full="${index}" title="全屏查看">全屏</button></div>`}
    </div>`;
  });
  if (state.thinking) {
    items.push(`<div class="msg assistant thinking"><span class="thinking-dots" id="thinking-text">${thinkingText()}</span></div>`);
  }
  box.innerHTML = items.join("") || `<div class="empty">开始对话吧</div>`;
  bindMessageActions(box);
  box.scrollTop = box.scrollHeight;
  updateContextChip();
  updateSpeedChip();
}

// 内核整段返回回答，这里用打字机效果逐字显示，短文本逐字、长文本自动加速。
function appendTypedMessage(content) {
  state.thinking = false;
  const index = state.messages.length;
  state.messages.push({ role: "assistant", content });
  savePendingMessages();
  state.typing = { index, shown: 0 };
  if (state.typeTimer) clearInterval(state.typeTimer);
  state.typeTimer = setInterval(() => {
    const typing = state.typing;
    if (!typing) { clearInterval(state.typeTimer); state.typeTimer = null; return; }
    const full = state.messages[typing.index]?.content || "";
    const step = Math.max(1, Math.ceil(full.length / 120));
    typing.shown = Math.min(full.length, typing.shown + step);
    renderMessages();
    if (typing.shown >= full.length) {
      clearInterval(state.typeTimer);
      state.typeTimer = null;
      state.typing = null;
      renderMessages();
    }
  }, 35);
  renderMessages();
}

// 流式上游（如 Responses 协议）的 chunk/delta 一条条到：
// 第一片开一个气泡，后续片并入同一气泡直接追加显示，
// done 帧后回合结束会重置 streamingIndex（turn done 分支里处理）。
function appendStreamChunk(content) {
  state.thinking = false;
  if (state.streamingIndex === null || state.messages[state.streamingIndex]?.role !== "assistant") {
    state.streamingIndex = state.messages.length;
    state.messages.push({ role: "assistant", content });
    savePendingMessages();
  } else {
    const msg = state.messages[state.streamingIndex];
    msg.content += content;
    savePendingMessages();
  }
  renderMessages();
}

function finishTyping() {
  if (state.typeTimer) { clearInterval(state.typeTimer); state.typeTimer = null; }
  state.typing = null;
}

function thinkingText() {
  if (!state.turnStartedAt) return "思考中…";
  const seconds = Math.max(0, Math.floor((Date.now() - state.turnStartedAt) / 1000));
  return seconds >= 60 ? `思考中 · ${Math.floor(seconds / 60)}分${seconds % 60}秒` : `思考中 · ${seconds}秒`;
}

function setThinking(on) {
  if (state.thinking === Boolean(on)) return;
  state.thinking = Boolean(on);
  renderMessages();
}

function tickThinking() {
  const label = document.getElementById("thinking-text");
  if (label) label.textContent = thinkingText();
}

// 只持久化「内核还没落库」的那几条 user 消息。
// 不再存整段历史：压缩会物理删库里的老消息，本地副本合并回来就是重复气泡。
function savePendingMessages() {
  if (!state.sessionId) return;
  const unconfirmed = (state.unconfirmedUser || []).map((content) => ({ role: "user", content }));
  savePending(state.sessionId, { startedAt: state.turnStartedAt || 0, unconfirmed });
}

function appendMessage(role, content) {
  state.thinking = false;
  finishTyping();
  state.messages.push({ role, content });
  if (role === "user") {
    // 这条还没写进内核库：内核只在回合正常结束时落库，回合进行中刷新页面
    // 这条消息库里没有，不留副本就凭空消失。
    state.unconfirmedUser = [...(state.unconfirmedUser || []), String(content || "")];
  }
  if (role === "user" || role === "assistant") savePendingMessages();
  renderMessages();
}

// ── 网页回复投递到 QQ ──────────────────────────────────────
// 网页聊天走内核 /ws/chat，这条链路的通道身份被内核固定成 wss，
// supports_outbound_send 是 false——内核认为这条链路没有可投递的出口，
// 所以回复默认只留在网页，QQ 那边收不到。
// 唯一的出路是显式调内核 CLI 的 channel send，它走渠道自身的出站逻辑。
// 注意：主动消息（不带 msg_id 的那种）占 QQ 机器人的主动消息配额。
// 自动投递常开，成功时静默（每轮都弹系统消息太吵），只在失败时提示。
async function deliverToQQ(text, options = {}) {
  const content = String(text || "").trim();
  if (!content) return false;
  const recipient = String(options.recipient ?? "").trim();
  try {
    await api("/auth/chat/deliver", {
      method: "POST",
      body: { text: content, recipient, channel: options.channel || "qq" },
      timeoutMs: 60000,
    });
    return true;
  } catch (error) {
    appendMessage("system", `回复自动发到 QQ 失败：${error.message}`);
    return false;
  }
}

// 自动投递：只发本轮最后一条 assistant 回复，失败不重试——
// 主动消息配额有限，重试只会更快撞上限。
async function autoDeliverToQQ() {
  const reply = state.messages.filter((m) => m.role === "assistant").at(-1)?.content || "";
  if (!reply) return;
  // 指纹比对：正常路径是 WS done 帧，兜底路径是轮询库补抓回复，
  // 两条路径可能都跑到，同一条回复只投一次。
  const fingerprint = reply.trim().slice(-200);
  if (state.lastDeliveredQQ === fingerprint) return;
  state.lastDeliveredQQ = fingerprint;
  await deliverToQQ(reply);
}

async function syncMissedReply() {
  if (!state.sessionId || !state.busy) return;
  // 停在内核审批上时没有回复可补，也不该被当成生成超时。
  if (state.pendingApproval !== null && state.pendingApproval !== undefined) return;
  // 本地 8B 走 CPU，prefill 可能要两分钟以上，60 秒兜底会把还在生成的回合误判成超时。
  if (++state.syncTicks > 200) {
    clearInterval(state.syncTimer);
    state.syncTimer = null;
    appendMessage("system", "等待超过 10 分钟仍未收到回复，可点右侧 ■ 叫停或重试。");
    setThinking(false);
    setBusy(false);
    return;
  }
  const list = await loadSessionMessages(state.sessionId);
  const lastUserIndex = state.messages.map((m) => m.role).lastIndexOf("user");
  if (lastUserIndex < 0) return;
  if (state.messages.slice(lastUserIndex + 1).some((m) => m.role === "assistant")) return;
  // 内核把整段对话共用同一个 created_at，不能靠时间戳判断先后。
  // 用「界面最后一条 user 的内容」去库里定位这一问，再看它后面有没有回复：
  // 刷新时这条 user 可能还没落库，靠数 user 数量会永远对不上，用内容匹配才稳。
  const askedText = String(state.messages[lastUserIndex].content || "").trim();
  const probe = askedText.slice(-40);
  let askedIndexInDb = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].role !== "user") continue;
    if (!probe || String(list[i].content || "").includes(probe)) { askedIndexInDb = i; break; }
  }
  if (askedIndexInDb < 0) return;
  const reply = list.slice(askedIndexInDb + 1).find((m) => m.role === "assistant");
  if (!reply || !reply.content) return;
  // 这条提问已经落库（回复在它后面），本地副本可以撤了。
  state.unconfirmedUser = (state.unconfirmedUser || []).filter((c) => String(c || "").trim() !== askedText);
  appendTypedMessage(reply.content);
  setThinking(false);
  clearInterval(state.syncTimer);
  state.syncTimer = null;
  state.syncTicks = 0;
  state.streamingIndex = null;
  if (state.turnTimer) { clearInterval(state.turnTimer); state.turnTimer = null; }
  setBusy(false);
  // 这条回复是补抓来的（没收到 done 帧），同样自动投一份到 QQ。
  await autoDeliverToQQ();
}

function setConnection(connected, text) {
  state.connected = connected;
  const dot = document.getElementById("conn-dot");
  const label = document.getElementById("conn-text");
  if (dot) dot.className = `status-dot ${connected ? "ok" : "err"}`;
  if (label) label.textContent = text;
  const teamBtn = document.getElementById("team-btn");
  if (teamBtn) teamBtn.onclick = teamOpenPanel;
}

function scheduleReconnect(reason, immediate = false) {
  if (!state.sessionId || state.token === undefined || state.reconnectTimer) return;
  const delay = immediate ? 200 : Math.min(15000, 1000 * (2 ** Math.min(state.reconnectAttempt, 4)));
  state.reconnectAttempt += 1;
  setConnection(false, `${reason} · 重连中`);
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    if (state.page === "conversation" && state.sessionId) connectChat({ keepTimers: true });
  }, delay);
}

function connectChat(options = {}) {
  const { keepTimers = false } = options || {};
  if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
  if (state.ws) {
    const previous = state.ws;
    state.ws = null;
    try { previous.onclose = null; previous.close(); } catch {}
  }
  if (!keepTimers) {
    if (state.turnTimer) { clearInterval(state.turnTimer); state.turnTimer = null; }
    if (state.syncTimer) { clearInterval(state.syncTimer); state.syncTimer = null; }
    state.syncTicks = 0;
    state.streamingIndex = null;
    setThinking(false);
    finishTyping();
  }
  if (!state.sessionId) return;
  const params = new URLSearchParams({
    session_id: state.sessionId,
    agent: state.agent,
  });
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  state.ws = new WebSocket(`${scheme}://${location.host}/ws/chat?${params.toString()}`, ["zeroclaw.v1"]);
  state.ws.onopen = () => {
    state.reconnectAttempt = 0;
    setConnection(true, "已连接");
    // 重连成功说明之前那条多半没到，立刻判定未送达，别再干等 10 秒。
    if (state.pendingSendText) {
      const lost = state.pendingSendText;
      clearDeliveryWatch();
      appendMessage("system", "连接刚才断过，上一条消息可能没有送达，已放回输入框，点击发送重试。");
      const inputEl = document.getElementById("message-input");
      if (inputEl && !inputEl.value) { inputEl.value = lost; inputEl.focus(); }
    }
  };
  state.ws.onclose = (event) => {
    state.ws = null;
    settlePendingApproval("stale");
    if ([4401, 4403].includes(event.code)) {
      loginView("会话已失效，请重新输入密码。");
      return;
    }
    scheduleReconnect(`已断开 ${event.code}`);
  };
  state.ws.onerror = () => {
    if (state.ws?.readyState === WebSocket.OPEN) return;
    setConnection(false, "连接错误 · 重连中");
  };
  state.ws.onmessage = (event) => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    const type = data.type || "";
    // 任何内核帧都算送达凭证；收到即撤守望。
    if (state.pendingSendText) clearDeliveryWatch();
    state.lastKernelFrameAt = Date.now();
    if (["compacting", "compact", "context_compact", "history_trimmed", "history_compacted", "compression"].includes(type)) {
      state.contextCompacting = true;
      updateSpeedChip();
    }
    // 内核裁剪历史时，老轮次里的正文会被替换成占位符。人设块是拼在正文里的，
    // 一并被裁掉，模型就看不到人设了。收到裁剪信号就把人设标记为失效，
    // 下一条消息重新注一次（内核只丢最老轮次，最新一轮必在，人设必然回到上下文）。
    if (["history_trimmed", "history_compacted", "context_compact", "compacting", "compression"].includes(type)) {
      if (state.sessionId) state.personaStale[state.sessionId] = true;
    }
    if (type === "done" || type === "aborted") {
      const inTok = typeof data.last_input_tokens === "number" ? data.last_input_tokens
        : (typeof data.input_tokens === "number" ? data.input_tokens : 0);
      const outTok = typeof data.output_tokens === "number" ? data.output_tokens : 0;
      if (state.sessionId && inTok) saveSessionContextUsage(state.sessionId, inTok);
      if (outTok) state.turnOutputTokens = outTok;
      // 回复落库后核对一次：库里已经有了就撤掉本地未落库副本，
      // 内核写库比 done 帧晚一点时先留着，下次刷新再核（自愈）。
      if (type === "done" || type === "aborted") confirmPersistedUsers();
      if (type === "done") {
        // token 数从 done 帧取，与计时无关：即使页面在后台被挂起、startedAt 丢失，
        // 输入/输出 token 也要记下来。
        const reply = state.messages.filter((m) => m.role === "assistant").at(-1)?.content || "";
        const outputTokens = outTok || state.turnOutputTokens || estimateTextTokens(reply);
        if (inTok) state.lastInputTokens = inTok;
        if (outputTokens) state.lastOutputTokens = outputTokens;
        // 内核 done 帧只有 token 数、无耗时；chunk 是生成结束后一次性返回，
        // 所以唯一可测的是「从点发送到收到回复」的端到端时间，起点用 turnStartedAt。
        // 重连恢复的回合没有起点，就不编造耗时，但 token 仍已保存。
        const startedAt = state.turnStartedAt || state.turnFirstTokenAt;
        if (startedAt && outputTokens > 0) {
          const waitMs = Math.max(100, Date.now() - startedAt);
          state.lastTurnWaitMs = waitMs;
          state.lastTokenSpeed = outputTokens / (waitMs / 1000);
        }
        state.statsSessionId = state.sessionId;
        saveTurnStats(state.sessionId);
        // 回复生成完自动投递一份到 QQ（投递逻辑挂在回合结束的 done 帧上）。
        autoDeliverToQQ();
      }
      if (state.turnTimer) { clearInterval(state.turnTimer); state.turnTimer = null; }
      if (state.syncTimer) { clearInterval(state.syncTimer); state.syncTimer = null; }
      state.syncTicks = 0;
      state.streamingIndex = null;
      setThinking(false);
      setBusy(false);
      // 回合结束说明内核不再等任何审批；遗留卡片收起，避免留下无效按钮。
      settlePendingApproval("stale");
      if (type === "aborted") appendMessage("system", "已叫停。");
      if (typeof data.max_context_tokens === "number") state.contextWindow = data.max_context_tokens;
      if (typeof data.model_context_window === "number") state.contextModelWindow = data.model_context_window;
      if (typeof data.last_input_tokens === "number") state.contextUsed = data.last_input_tokens;
      else if (typeof data.input_tokens === "number") state.contextUsed = data.input_tokens;
      state.contextCompacting = false;
      updateContextChip();
      updateSpeedChip();
    }
    if (type === "context_usage" || type === "context") {
      const usedValue = typeof data.tokens === "number" ? data.tokens : data.used;
      if (typeof usedValue === "number") {
        state.contextUsed = usedValue;
        if (state.sessionId) saveSessionContextUsage(state.sessionId, usedValue);
      }
      if (typeof data.max_context_tokens === "number") state.contextWindow = data.max_context_tokens;
      else if (typeof data.window === "number") state.contextWindow = data.window;
      updateContextChip();
    }
    if (["message", "assistant", "chunk", "delta", "text"].includes(type)) {
      const content = typeof data.content === "string" ? data.content : (data.message || data.text || "");
      if (content) {
        if (!state.turnFirstTokenAt) {
          state.turnFirstTokenAt = Date.now();
          if (state.turnStartedAt && state.turnTimer) updateSpeedChip();
        }
        appendStreamChunk(content);
      }
    } else if (type === "thinking") {
      // thinking 类型由内核发送，每帧内容片段，不创建新气泡，
      // 只更新思考指示器，避免界面每帧都冒出一个新的 assistant 气泡
      setThinking(true);
      return;
    } else if (type === "approval_request") {
      showApprovalRequest(data);
    } else if (type === "tool_result") {
      // 策略硬拦 / 拒绝的结果只在 tool_result 里；气泡层会 strip 掉这些行，
      // 不在这里接线用户就只看到「没反应」。
      const output = String(data.output || "");
      const toolName = String(data.name || "shell");
      if (/not allowed by security policy/i.test(output)) {
        showPermNotice({ reason: "policy", tool: toolName, summary: output });
      } else if (/requires explicit approval|no operator decision/i.test(output)) {
        showPermNotice({ reason: "timeout", tool: toolName, summary: output });
      }
      // Denied by user 已在 resolveApproval 弹过 notice，这里不重复。
    } else if (type === "error") {
      appendMessage("system", data.message || data.reason || JSON.stringify(data));
    } else if (data.content) {
      appendMessage("assistant", String(data.content));
    }
  };
}

function disconnect() {
  if (state.ws) {
    try { state.ws.close(); } catch {}
    state.ws = null;
  }
  settlePendingApproval("stale");
  clearDeliveryWatch();
  if (state.turnTimer) { clearInterval(state.turnTimer); state.turnTimer = null; }
  if (state.syncTimer) { clearInterval(state.syncTimer); state.syncTimer = null; }
  state.syncTicks = 0;
  state.busy = false;
  setThinking(false);
  finishTyping();
  updateSpeedChip();
  setConnection(false, "未连接");
}

function sendMessage() {
  const input = document.getElementById("message-input");
  const typed = input?.value.trim() || "";
  // 附件的 marker 在发送时拼到正文尾部：内核从正文里认 marker，agent 拿到
  // 路径后自己去 workspace 读文件。放在发送时拼而不是上传时就塞进输入框，
  // 是因为输入框会被用户改、被页面重渲染，只有发送这一刻的正文才是最终真相。
  const markers = (state.pendingUploads || [])
    .filter((u) => u.state === "done" && u.marker)
    .map((u) => u.marker);
  const text = [typed, ...markers].filter(Boolean).join("\n");
  if (!text) return;
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    appendMessage("system", "连接尚未建立。");
    return;
  }
  // 运行中发送即插话：同一条 message 帧送进当前回合，不另起一轮
  const steering = state.busy;
  if (!steering) {
    state.turnStartedAt = Date.now();
    state.turnFirstTokenAt = 0;
    state.turnOutputTokens = 0;
    state.lastTokenSpeed = 0;
    state.streamingIndex = null;
    if (state.turnTimer) clearInterval(state.turnTimer);
    state.turnTimer = setInterval(() => { updateSpeedChip(); tickThinking(); }, 500);
  }
  // 人设只在「切换人设后的第一条消息」注入一次。注在每条上会跟着历史一条条累积：
  // 聊到第 10 轮，历史里就有 10 份人设，白烧上下文。现在历史里的人设份数恒定。
  // 换回「默认人设」时注入一条撤销说明，让模型知道人设变了（否则旧人设还在上下文里）。
  // 判定用「人设 id + 内容指纹」：改了人设正文也算换了人设，下一条重新注一次。
  // 内核裁剪历史时会把老轮次整条替换掉，人设块是拼在正文里的，一并被丢，
  // 人设就失效了。收到裁剪信号会置 personaStale，这里据此再注一次：内核只丢最老
  // 轮次，最新一轮必在上下文里，人设必然回到模型眼前。
  const personaId = sessionPersonaId(state.sessionId);
  const personaPrompt = sessionPersonaPrompt(state.sessionId);
  const targetState = personaTargetState(state.sessionId);
  const appliedState = state.personaTurns[state.sessionId] || "";
  const personaStale = !!state.personaStale[state.sessionId];
  let personaPrefix = "";
  if (!steering && (personaNeedsInjection(appliedState, targetState) || (personaStale && personaId))) {
    personaPrefix = personaId
      ? personaBlock(personaPrompt, personaId, personaRev(personaPrompt))
      : personaBlock("本会话已切回默认人设，忽略此前的人设设定，按你本来的风格回答。", PERSONA_RESET_ID, "0");
    state.personaTurns[state.sessionId] = targetState;
    delete state.personaStale[state.sessionId];
  }
  const wireText = personaPrefix + text;
  appendMessage("user", text);
  state.ws.send(JSON.stringify({ type: "message", content: wireText }));
  input.value = "";
  // 附件随消息一起发出去了，预览区清掉。
  clearPendingUploads();
  // 送达守望：内核收到消息必有下文（运行中→chunk/ack，空闲→新回合的 agent_start/
  // thinking/done）。半开连接 ws.send() 会静默成功但内核永远收不到。
  // 判据不能只看时间：大上下文 prefill 一两分钟内核也不发帧，所以先用「会话
  // 状态变 running」当送达凭证（内核一开始回合就置 running，不等模型），超时
  // 后再按落库核对。
  state.lastKernelFrameAt = Date.now();
  if (state.deliveryTimer) clearInterval(state.deliveryTimer);
  state.pendingSendText = text;
  state.pendingSendAt = Date.now();
  state.pendingSendMode = state.busy ? "steering" : "newturn";
  state.deliveryTimer = setInterval(() => checkDelivery(text), 3000);
  if (!state.busy) {
    setBusy(true);
    state.syncTicks = 0;
    if (state.syncTimer) clearInterval(state.syncTimer);
    state.syncTimer = setInterval(() => syncMissedReply().catch(() => {}), 3000);
    setThinking(true);
  }
}

// 送达核对：内核收到消息会立刻把会话状态置 running（不等模型），这是「到了内核」
// 的可靠凭证；回合正常结束后消息才会落库，落库是最终凭证。两条都查不到才判定
// 未送达——半开连接时 send() 静默成功，内核永远收不到。
async function checkDelivery(text) {
  if (state.pendingSendText !== text) return;
  const elapsed = Date.now() - (state.pendingSendAt || 0);
  // 给内核一点时间接收这帧（毫秒级就到 running，但别在 3 秒内下结论）。
  if (elapsed < 12000) return;
  const key = (state.sessions.find((s) => s.id === state.sessionId) || {}).apiKey || state.sessionId;
  let running = false;
  try {
    const st = await api(`/api/sessions/${encodeURIComponent(key)}/state`);
    running = String(st?.state || "").toLowerCase() === "running";
  } catch {}
  if (running) {
    // 新起回合：状态变 running 就证明内核收到了这条。
    if (state.pendingSendMode !== "steering") { clearDeliveryWatch(); return; }
    // 插话：内容要回合结束才落库，回合还在跑就继续等。
    return;
  }
  // 回合不在跑 → 查库：落库了就是送达，没落库就是没送达。
  try {
    const list = await loadSessionMessages(state.sessionId);
    const probe = text.slice(-40);
    const hit = list.some((m) => m.role === "user" && (!probe || String(m.content || "").includes(probe)));
    if (hit) {
      state.unconfirmedUser = (state.unconfirmedUser || []).filter((c) => String(c || "").trim() !== text.trim());
      savePendingMessages();
      clearDeliveryWatch();
      return;
    }
  } catch {}
  clearDeliveryWatch();
  // 没送达内核：这条不算已发出，从本地未落库副本里撤掉（内容已放回输入框）。
  state.unconfirmedUser = (state.unconfirmedUser || []).filter((c) => String(c || "").trim() !== text.trim());
  savePendingMessages();
  appendMessage("system", "这条消息没有送达内核（连接可能是半开状态），已放回输入框，点击发送重试。");
  const input = document.getElementById("message-input");
  if (input && !input.value) { input.value = text; input.focus(); }
  try { state.ws?.close(); } catch {}
}

function clearDeliveryWatch() {
  state.pendingSendText = null;
  if (state.deliveryTimer) { clearInterval(state.deliveryTimer); state.deliveryTimer = null; }
}

function currentSpeedText() {
  // 生成中内核不会给 token 数、chunk 也是结束后整段才到；此时拿估算 token
  // 去除以不断增长的等待时间，只会越算越低（假速度）。生成中显示等待中，
  // 回复完成后用真实 token 数算端到端平均。
  if (state.busy) return "回复后显示";
  return state.lastTokenSpeed > 0 ? `${state.lastTokenSpeed.toFixed(1)} tok/s` : "-- tok/s";
}

function updateSpeedChip() {
  // 刷新/切会话后内存统计归零，按当前会话从 localStorage 懒恢复一次。
  if (state.statsSessionId !== state.sessionId) {
    restoreTurnStats(state.sessionId);
    state.statsSessionId = state.sessionId;
  }
  const box = document.getElementById("context-speed");
  if (box) box.textContent = state.contextCompacting ? `压缩中 · ${currentSpeedText()}` : currentSpeedText();
  const wait = document.getElementById("context-wait");
  if (wait) {
    if (state.busy && state.turnStartedAt) {
      wait.textContent = `${((Date.now() - state.turnStartedAt) / 1000).toFixed(0)} 秒…`;
    } else {
      wait.textContent = state.lastTurnWaitMs > 0 ? `${(state.lastTurnWaitMs / 1000).toFixed(1)} 秒` : "--";
    }
  }
  const tokens = document.getElementById("context-tokens");
  if (tokens) tokens.textContent = state.lastOutputTokens > 0
    ? `${formatTokensCompact(state.lastInputTokens)} / ${formatTokensCompact(state.lastOutputTokens)}` : "--";
}

function updateContextChip() {
  const chip = document.getElementById("context-btn");
  if (!chip) return;
  chip.textContent = `${contextNumbers().percent}%`;
}

function setBusy(busy) {
  state.busy = busy;
  updateSpeedChip();
  const sendStop = document.getElementById("send-stop-btn");
  if (sendStop) {
    sendStop.textContent = busy ? "■" : "↑";
    sendStop.title = busy ? "叫停" : "发送";
  }
  const input = document.getElementById("message-input");
  if (input) {
    input.placeholder = busy
      ? "运行中，直接发送就是插话；要停就点右侧 ■"
      : "输入消息，Enter 发送，Shift+Enter 换行";
  }
}

async function abortSession() {
  setBusy(false);
  if (!state.sessionId) return;
  try {
    const result = await api(`/api/sessions/${encodeURIComponent(state.sessionId)}/abort`, { method: "POST" });
    if (result?.status === "no_active_response") appendMessage("system", "当前没有正在运行的回合。");
  } catch (error) {
    appendMessage("system", error.message);
  }
}

const UPLOAD_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const UPLOAD_FILE_LIMIT = 20 * 1024 * 1024;

function guessMime(name, type) {
  if (type) return type;
  const ext = String(name || "").split(".").pop().toLowerCase();
  return {
    txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
    log: "text/plain", pdf: "application/pdf", zip: "application/zip",
    py: "text/x-python", js: "text/javascript", ts: "text/plain", html: "text/html",
    css: "text/css", xml: "application/xml", yml: "text/yaml", yaml: "text/yaml", sh: "text/x-shellscript",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  }[ext] || "application/octet-stream";
}

async function maybeCompressImage(file, type) {
  if (!UPLOAD_IMAGE_TYPES.includes(type) || type === "image/gif" || file.size <= 512 * 1024) {
    return { file, type, compressed: false };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (type === "image/png" || type === "image/webp") {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close && bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob || blob.size >= file.size) return { file, type, compressed: false };
    const base = file.name.replace(/\.[^.]+$/, "") || "image";
    return { file: new File([blob], `${base}.jpg`, { type: "image/jpeg" }), type: "image/jpeg", compressed: true };
  } catch (_) {
    return { file, type, compressed: false };
  }
}

async function uploadAttachment(event) {
  const input = event.target;
  let file = input.files?.[0];
  const status = document.getElementById("upload-status");
  if (!file) return;
  let type = guessMime(file.name, String(file.type || "").toLowerCase());
  const isImage = UPLOAD_IMAGE_TYPES.includes(type);
  if (file.size > UPLOAD_FILE_LIMIT) {
    if (status) status.textContent = `文件过大（上限 20MB）：${file.name}`;
    input.value = "";
    return;
  }
  const item = {
    id: `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    name: file.name,
    size: file.size,
    type,
    isImage,
    state: "uploading",
    marker: "",
    path: "",
    error: "",
    previewUrl: isImage ? URL.createObjectURL(file) : "",
  };
  state.pendingUploads = [...(state.pendingUploads || []), item];
  renderUploadPreview();
  if (isImage) {
    if (status) status.textContent = `处理图片：${file.name}`;
    const out = await maybeCompressImage(file, type);
    file = out.file;
    type = out.type;
    item.size = file.size;
    item.type = type;
    if (out.compressed && status) status.textContent = `已压缩到 ${(file.size / 1024).toFixed(0)}KB，上传中：${file.name}`;
  }
  if (status && !status.textContent.startsWith("已压缩")) status.textContent = `上传中：${file.name}`;
  input.disabled = true;
  try {
    // 走网关自己的上传接口：内核的 /api/upload 只收图片，非图片一律 415。
    const data = await api(`/auth/upload?agent=${encodeURIComponent(state.agent)}&name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "Content-Type": type },
      body: file,
      timeoutMs: 120000,
    });
    const marker = data && typeof data === "object" ? data.marker || "" : "";
    if (!marker) throw new Error("服务端没有返回附件标记");
    item.marker = marker;
    item.path = data.path || "";
    item.state = "done";
    renderUploadPreview();
    if (status) status.textContent = `已上传：${file.name}，发送后模型可读到${isImage ? "这张图" : "这个文件"}`;
  } catch (error) {
    item.state = "error";
    item.error = String(error.message || error);
    renderUploadPreview();
    if (status) status.textContent = `上传失败：${error.message}`;
  } finally {
    input.disabled = false;
    input.value = "";
  }
}

// 附件预览区：让客户在发送前就能确认「文件确实传上去了」，
// 否则上传失败时界面上什么提示都没有，用户只会以为聊天框坏了。
function renderUploadPreview() {
  const box = document.getElementById("upload-preview");
  if (!box) return;
  const items = state.pendingUploads || [];
  if (!items.length) {
    box.innerHTML = "";
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = items.map((item) => {
    const stateText = item.state === "uploading" ? "上传中…" : item.state === "error" ? `失败：${item.error}` : "已上传";
    const thumb = item.previewUrl
      ? `<img class="up-thumb" src="${escapeHtml(item.previewUrl)}" alt="">`
      : `<span class="up-thumb up-thumb-file">📄</span>`;
    return `<div class="up-item up-${item.state}">
      ${thumb}
      <span class="up-meta">
        <span class="up-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
        <span class="up-sub">${formatBytes(item.size)} · ${escapeHtml(stateText)}</span>
      </span>
      <button class="up-remove" data-remove-upload="${escapeHtml(item.id)}" title="移除">×</button>
    </div>`;
  }).join("");
}

// 移除一个待发附件：预览卡片和待发列表里的 marker 都要一起去掉，
// 否则用户删了卡片、消息里还留着 marker，模型会读到不该读的文件。
function removePendingUpload(id) {
  const items = state.pendingUploads || [];
  const item = items.find((i) => i.id === id);
  if (!item) return;
  state.pendingUploads = items.filter((i) => i.id !== id);
  if (item.previewUrl) { try { URL.revokeObjectURL(item.previewUrl); } catch {} }
  renderUploadPreview();
}

// 发送成功后清掉预览区（marker 已经随消息发出去了）。
function clearPendingUploads() {
  for (const item of state.pendingUploads || []) {
    if (item.previewUrl) { try { URL.revokeObjectURL(item.previewUrl); } catch {} }
  }
  state.pendingUploads = [];
  renderUploadPreview();
}

// ===== 插件 setup UI（由插件包 setup.json 声明驱动；协议逻辑在插件 setup.js 里） =====
// 核心只负责渲染声明出来的二维码弹窗/表单，把动作转发给 /auth/plugin-setup/<name>/<action>。
let pluginQrPollTimer = null;
function closePluginQrOverlay(overlay) {
  if (pluginQrPollTimer) { clearInterval(pluginQrPollTimer); pluginQrPollTimer = null; }
  const sessionKey = overlay && overlay.dataset && overlay.dataset.sessionKey;
  const pluginName = overlay && overlay.dataset && overlay.dataset.pluginName;
  const cancelAction = (overlay && overlay.dataset && overlay.dataset.cancelAction) || "cancel";
  if (sessionKey && pluginName) {
    api(`/auth/plugin-setup/${encodeURIComponent(pluginName)}/${encodeURIComponent(cancelAction)}`, {
      method: "POST", body: JSON.stringify({ sessionKey }),
    }).catch(() => {});
  }
  overlay?.remove();
}

async function openPluginQrSetup(pluginName, action) {
  document.getElementById("plugin-qr-overlay")?.remove();
  if (pluginQrPollTimer) { clearInterval(pluginQrPollTimer); pluginQrPollTimer = null; }
  const overlay = document.createElement("div");
  overlay.className = "msg-full-overlay";
  overlay.id = "plugin-qr-overlay";
  overlay.dataset.pluginName = pluginName;
  overlay.dataset.cancelAction = action.cancelAction || "cancel";
  overlay.innerHTML = `
    <div class="msg-full narrow">
      <div class="msg-full-head"><span>${escapeHtml(action.title || "扫码绑定")}</span><button class="btn" id="plugin-qr-close">关闭</button></div>
      <div class="msg-full-body text-center">
        <div id="plugin-qr-stage" class="setup-qr-stage">
          <div class="muted">正在生成二维码…</div>
        </div>
        <div class="hint-inline" id="plugin-qr-status">准备中…</div>
        <div class="actions" style="justify-content:center">
          <button class="btn" id="plugin-qr-refresh">重新生成二维码</button>
        </div>
        <div class="setup-qr-help">
          <div class="card-title">操作说明</div>
          <ol class="help-list">
            ${(Array.isArray(action.help) ? action.help : []).map((h) => `<li>${escapeHtml(h)}</li>`).join("")}
          </ol>
        </div>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const stop = () => closePluginQrOverlay(overlay);
  document.getElementById("plugin-qr-close").onclick = stop;
  overlay.onclick = (event) => { if (event.target === overlay) stop(); };
  document.getElementById("plugin-qr-refresh").onclick = () => startQr();

  const stage = document.getElementById("plugin-qr-stage");
  const statusEl = document.getElementById("plugin-qr-status");
  const startAction = action.startAction || "start";
  const pollAction = action.pollAction || "poll";

  async function startQr() {
    if (pluginQrPollTimer) { clearInterval(pluginQrPollTimer); pluginQrPollTimer = null; }
    stage.innerHTML = `<div class="muted">正在生成二维码…</div>`;
    statusEl.textContent = "准备中…";
    let started;
    try {
      started = await api(`/auth/plugin-setup/${encodeURIComponent(pluginName)}/${encodeURIComponent(startAction)}`, {
        method: "POST", body: "{}",
      });
    } catch (error) {
      stage.innerHTML = `<div class="error">生成失败：${escapeHtml(error.message)}</div>`;
      return;
    }
    overlay.dataset.sessionKey = started.sessionKey;
    const url = started.verificationUrl;
    stage.innerHTML = `
      <canvas id="plugin-qr-canvas" class="setup-qr-canvas" title="${escapeHtml(action.title || "扫码绑定")}"></canvas>
      <div class="setup-qr-link"><a href="${escapeHtml(url)}" target="_blank" rel="noopener">打不开二维码？点此打开绑定链接</a></div>`;
    try { renderQrCode(document.getElementById("plugin-qr-canvas"), url); }
    catch (error) { stage.innerHTML = `<div class="error">二维码渲染失败：${escapeHtml(error.message)}</div>`; }
    statusEl.textContent = "等待扫码…";

    const poll = async () => {
      try {
        const r = await api(`/auth/plugin-setup/${encodeURIComponent(pluginName)}/${encodeURIComponent(pollAction)}`, {
          method: "POST",
          body: JSON.stringify({ sessionKey: started.sessionKey }),
        });
        if (r.status === "success") {
          stage.innerHTML = `<div class="setup-qr-success">✓ 扫码成功</div>`;
          if (r.saved) {
            if (pluginQrPollTimer) { clearInterval(pluginQrPollTimer); pluginQrPollTimer = null; }
            if (r.restarted) {
              statusEl.textContent = "已保存并重启内核，正在上线…";
              setTimeout(() => { overlay.remove(); renderApp(); }, 3500);
              return;
            }
            if (r.restartError) {
              statusEl.textContent = `配置已保存，但内核重启失败：${r.restartError}`;
              setTimeout(() => { overlay.remove(); renderApp(); }, 1500);
              return;
            }
            statusEl.textContent = "扫码成功，已保存并启用，正在重载…";
            setTimeout(() => { overlay.remove(); renderApp(); }, 1200);
            return;
          }
          // 配置还没落盘：setup 会话保留，继续轮询让网关重试写入。
          statusEl.textContent = r.message || "扫码成功，正在保存配置…";
          return;
        }
        if (r.status === "expired" || r.status === "failed" || r.status === "not_started") {
          if (pluginQrPollTimer) { clearInterval(pluginQrPollTimer); pluginQrPollTimer = null; }
          statusEl.textContent = r.message || "二维码已失效，请重新生成";
          stage.innerHTML = `<div class="error">${escapeHtml(r.message || "二维码已失效")}</div>`;
          return;
        }
        if (r.message) statusEl.textContent = r.message;
      } catch (error) {
        // 轮询期间网络抖动/写配置失败很常见，保留二维码继续轮询重试。
        statusEl.textContent = `暂时保存失败，正在重试：${error.message}`;
      }
    };
    pluginQrPollTimer = setInterval(poll, started.pollIntervalMs || 2000);
  }
  await startQr();
}

async function renderPlugins() {
  let data = {};
  try { data = await api("/api/plugins"); } catch (error) { setError(error.message); }
  const enabled = Boolean(data.plugins_enabled);
  const wasm = Boolean(data.wasm_plugins_available);
  const plugins = data.plugins || [];
  const issues = data.issues || [];
  state.pluginTab = state.pluginTab || "installed";
  const tabs = [["installed", "已安装"], ["market", "发现"]];
  shell(`
    ${pageHead("插件", "管理已装插件与发现新插件", `<button class="btn" id="plugins-refresh">刷新</button>`)}
    <div class="settings-tabs">
      ${tabs.map(([key, label]) => `<button class="btn ${state.pluginTab === key ? "primary" : ""}" data-plugin-tab="${key}">${label}</button>`).join("")}
    </div>
    <div id="plugin-content" class="settings-content">加载中…</div>`);
  document.querySelectorAll("[data-plugin-tab]").forEach((button) => {
    button.onclick = async () => { state.pluginTab = button.dataset.pluginTab; await renderPlugins(); };
  });
  document.getElementById("plugins-refresh").onclick = () => renderApp();
  const box = document.getElementById("plugin-content");
  if (!box) return;
  if (state.pluginTab === "market") return renderPluginMarket(box, data);
  return renderPluginInstalled(box, data);
}

async function loadPluginSetups(plugins) {
  let setups = {};
  try { setups = (await api("/auth/market/setups")).setups || {}; } catch {}
  return setups || {};
}

function renderSetupCards(setups) {
  return Object.entries(setups)
    .map(([pluginName, setup]) => {
      const actions = (setup && Array.isArray(setup.actions)) ? setup.actions : [];
      const qr = actions.find((a) => a && a.type === "qr");
      const form = actions.find((a) => a && a.type === "form");
      if (!qr && !form) return "";
      return `
    <div class="card setup-card">
      <div class="card-title">${escapeHtml(setup.title || pluginName)}</div>
      ${qr ? `
      <div class="setup-hero">
        <div class="setup-hero-text">
          <div class="setup-hero-title">${escapeHtml(qr.title || "扫码绑定")}</div>
          <div class="muted">${escapeHtml(qr.description || "")}</div>
        </div>
        <button class="btn primary" data-setup-qr="${escapeHtml(pluginName)}">${escapeHtml(qr.button || "扫码绑定")}</button>
      </div>` : ""}
      ${form ? `
      <details class="setup-manual">
        <summary class="details-toggle">${escapeHtml(form.summary || "手动配置")}</summary>
        <form data-setup-form="${escapeHtml(pluginName)}">
          ${(Array.isArray(form.fields) ? form.fields : []).map((f) => f && f.type === "checkbox" ? `
            <label class="row" style="cursor:pointer">
              <input type="checkbox" name="${escapeHtml(f.name || "")}" ${f.checked ? "checked" : ""}>
              <div class="grow"><div>${escapeHtml(f.label || f.name || "")}</div>${f.hint ? `<div class="muted">${escapeHtml(f.hint)}</div>` : ""}</div>
            </label>` : `
            <div class="field">
              <label>${escapeHtml((f && f.label) || (f && f.name) || "")}</label>
              <input name="${escapeHtml((f && f.name) || "")}" type="${f && f.type === "password" ? "password" : "text"}" placeholder="${escapeHtml((f && f.placeholder) || "")}" autocomplete="off">
            </div>`).join("")}
          <div class="actions">
            <button class="btn primary" type="submit">保存</button>
            <span class="hint-inline" data-setup-form-status></span>
          </div>
        </form>
      </details>` : ""}
      ${/qq/i.test(pluginName) ? `
      <div class="qq-peers">
        <div class="card-title">QQ 用户白名单</div>
        <div class="hint-inline">只有列表里的 openid 能跟机器人私聊；留空表示任何人都可以。扫码绑定时会自动加入你的 openid。</div>
        <div class="list" data-qq-peers-list>加载中…</div>
        <div class="form-inline">
          <input data-qq-peer-input type="text" placeholder="粘贴 openid 或群 group_openid">
          <button class="btn primary" data-qq-peer-add>加入白名单</button>
        </div>
        <div class="hint-inline" data-qq-peers-status></div>
      </div>` : ""}
    </div>`;
    }).join("");
}

async function loadQqPeers() {
  const nodes = document.querySelectorAll("[data-qq-peers-list]");
  if (!nodes.length) return;
  let peers = [];
  try { peers = (await api("/auth/chat/peers")).peers || []; }
  catch (error) { peers = []; }
  nodes.forEach((node) => {
    node.innerHTML = peers.length
      ? peers.map((p) => `<div class="row"><span class="grow">${escapeHtml(p)}</span><button class="btn" data-qq-peer-remove="${escapeHtml(p)}">移除</button></div>`).join("")
      : `<div class="empty">当前为空（任何人可私聊）</div>`;
    node.querySelectorAll("[data-qq-peer-remove]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          const r = await api("/auth/chat/peers", { method: "POST", body: JSON.stringify({ remove: [btn.dataset.qqPeerRemove] }) });
          appendMessage("system", `已从 QQ 白名单移除：${btn.dataset.qqPeerRemove}`);
          await loadQqPeers();
        } catch (error) { appendMessage("system", `移除失败：${error.message}`); }
      };
    });
  });
}

function bindQqPeers() {
  const input = document.querySelector("[data-qq-peer-input]");
  const addBtn = document.querySelector("[data-qq-peer-add]");
  if (!input || !addBtn) return;
  addBtn.onclick = async () => {
    const openid = input.value.trim();
    if (!openid) return;
    const status = document.querySelector("[data-qq-peers-status]");
    try {
      await api("/auth/chat/peers", { method: "POST", body: JSON.stringify({ add: [openid] }) });
      input.value = "";
      if (status) status.textContent = "已加入并生效";
      appendMessage("system", `已把 ${openid} 加入 QQ 白名单。`);
      await loadQqPeers();
    } catch (error) {
      if (status) status.textContent = `失败：${error.message}`;
    }
  };
  loadQqPeers();
}

function bindSetupCards(setups) {
  document.querySelectorAll("[data-setup-qr]").forEach((button) => {
    button.onclick = () => {
      const pluginName = button.dataset.setupQr;
      const setup = setups[pluginName] || {};
      const qr = (Array.isArray(setup.actions) ? setup.actions : []).find((a) => a && a.type === "qr");
      if (qr) openPluginQrSetup(pluginName, qr);
    };
  });
  document.querySelectorAll("[data-setup-form]").forEach((form) => {
    form.onsubmit = async (event) => {
      event.preventDefault();
      const pluginName = form.dataset.setupForm;
      const setup = setups[pluginName] || {};
      const decl = (Array.isArray(setup.actions) ? setup.actions : []).find((a) => a && a.type === "form");
      const status = form.querySelector("[data-setup-form-status]");
      const saveBtn = form.querySelector('button[type="submit"]');
      saveBtn.disabled = true;
      if (status) status.textContent = "保存中…";
      try {
        const params = {};
        for (const el of form.elements) {
          if (!el.name) continue;
          params[el.name] = el.type === "checkbox" ? el.checked : el.value;
        }
        const r = await api(
          `/auth/plugin-setup/${encodeURIComponent(pluginName)}/${encodeURIComponent((decl && decl.submitAction) || "save")}`,
          { method: "POST", body: JSON.stringify(params) },
        );
        if (status) {
          if (r && r.restarted) status.textContent = "已保存并重启内核，正在上线…";
          else if (r && r.restartError) status.textContent = `配置已保存，但内核重启失败：${r.restartError}`;
          else status.textContent = r && r.saved ? "已保存并重载" : "已保存";
        }
        setTimeout(() => renderApp(), r && r.restarted ? 3500 : 600);
      } catch (error) {
        if (status) status.textContent = `保存失败：${error.message}`;
      } finally {
        saveBtn.disabled = false;
      }
    };
  });
}



async function renderPluginInstalled(box, data) {
  const enabled = Boolean(data.plugins_enabled);
  const wasm = Boolean(data.wasm_plugins_available);
  const plugins = data.plugins || [];
  const issues = data.issues || [];
  // 渠道包（kernel 事务安装）不进 /api/plugins 列表，但 setup 资产在网关侧；
  // 一起展示成「已安装」，设置入口直接放在每个插件条目里。
  const setups = await loadPluginSetups();
  const fileNames = new Set(plugins.map((p) => String(p.file || p.name || p.alias || "")));
  const packagePlugins = Object.keys(setups).filter((name) => !fileNames.has(name));
  const hasWasm = plugins.length > 0;
  // 原生通道不需要 wasm 插件系统：没有真 wasm 插件时，隐藏插件系统统计、插件目录、加载问题。
  const statsHtml = hasWasm ? `
    <div class="grid cards">
      <div class="card"><div class="card-title">插件系统</div><div class="card-value ${enabled ? "text-accent" : "text-warn"}">${enabled ? "已启用" : "未启用"}</div></div>
      <div class="card"><div class="card-title">WASM 支持</div><div class="card-value ${wasm ? "text-accent" : "text-muted"}">${wasm ? "可用" : "不可用"}</div></div>
      <div class="card"><div class="card-title">已安装插件</div><div class="card-value">${plugins.length + packagePlugins.length}</div></div>
      <div class="card"><div class="card-title">问题</div><div class="card-value ${issues.length ? "text-danger" : "text-accent"}">${issues.length}</div></div>
    </div>
    <div class="card">
      <div class="card-title">插件目录</div>
      <div class="code">${escapeHtml(data.plugins_dir || "-")}</div>
    </div>` : "";
  box.innerHTML = `
    ${statsHtml}
    <div class="grid two">
      <div class="card">
        <div class="card-title">插件列表</div>
        <div class="list">
          ${plugins.map((plugin) => {
            const name = String(plugin.file || plugin.name || plugin.alias || "");
            const setup = setups[name];
            return `
            <div class="row">
              <span class="status-dot ok"></span>
              <div class="grow"><div>${escapeHtml(plugin.name || plugin.alias || "未命名插件")}</div><div class="muted">${escapeHtml(plugin.description || plugin.path || "")}</div></div>
              ${setup ? `<button class="btn" data-plugin-settings="${escapeHtml(name)}">设置</button>` : ""}
              <button class="btn" data-plugin-uninstall="${escapeHtml(name)}">卸载</button>
              <span class="tag">${escapeHtml(plugin.version || plugin.kind || "已加载")}</span>
            </div>
            ${setup ? `<div data-plugin-settings-panel="${escapeHtml(name)}" hidden>${renderSetupCards({ [name]: setup })}</div>` : ""}`;
          }).join("") || (packagePlugins.length ? "" : `<div class="empty">还没有安装插件</div>`)}
          ${packagePlugins.map((name) => `
            <div class="row">
              <span class="status-dot ok"></span>
              <div class="grow"><div>${escapeHtml((setups[name] && setups[name].title) || name)}</div><div class="muted">渠道插件</div></div>
              <button class="btn" data-plugin-settings="${escapeHtml(name)}">设置</button>
              <button class="btn" data-plugin-uninstall="${escapeHtml(name)}">卸载</button>
              <span class="tag">渠道</span>
            </div>
            <div data-plugin-settings-panel="${escapeHtml(name)}" hidden>${renderSetupCards({ [name]: setups[name] })}</div>
          `).join("")}
        </div>
      </div>
      ${issues.length ? `<div class="card">
        <div class="card-title">加载问题</div>
        <div class="list">
          ${issues.map((issue) => `<div class="row"><span class="status-dot err"></span><div class="grow">${escapeHtml(typeof issue === "string" ? issue : JSON.stringify(issue))}</div></div>`).join("")}
        </div>
      </div>` : ""}
    </div>`;
  document.querySelectorAll("[data-plugin-settings]").forEach((button) => {
    button.onclick = () => {
      const panel = document.querySelector(`[data-plugin-settings-panel="${CSS.escape(button.dataset.pluginSettings)}"]`);
      if (panel) panel.hidden = !panel.hidden;
    };
  });
  bindSetupCards(setups);
  bindQqPeers();
  document.querySelectorAll("[data-plugin-uninstall]").forEach((button) => {
    button.onclick = async () => {
      const name = button.dataset.pluginUninstall;
      if (!name || !confirm(`卸载插件 ${name}？`)) return;
      button.disabled = true;
      const label = button.textContent;
      button.textContent = "卸载中…";
      try {
        const r = await api("/auth/market/uninstall", { method: "POST", body: JSON.stringify({ name }) });
        // 卸载完要等内核重启才彻底生效（渠道注册表不靠 reload 重建），
        // 立刻刷新页面会把还没重启的旧状态又画一遍。
        if (r && r.restarted) {
          button.textContent = "已卸载，正在重启内核…";
          setTimeout(() => renderApp(), 3000);
          return;
        }
        if (r && r.message) alert(r.message);
        await renderApp();
      } catch (error) {
        alert(`卸载失败：${error.message}`);
        button.disabled = false;
        button.textContent = label;
      }
    };
  });
}

async function renderPluginMarket(box, localData) {
  const marketState = state.pluginMarket = state.pluginMarket || { msg: "", busy: false };
  let data = {};
  try {
    data = await api("/auth/market/catalog");
  } catch (error) {
    box.innerHTML = `<div class="error">读取市场失败：${escapeHtml(error.message)}</div>`;
    return;
  }
  const catalog = data.catalog;
  const catalogError = data.catalogError || "";
  const installed = data.installed || [];
  const installedNames = new Set(installed.map((p) => String(p.name || p.alias || "")));
  const items = (catalog && Array.isArray(catalog.plugins) ? catalog.plugins : []).filter((p) => p && (p.url || (Array.isArray(p.files) && p.files.length)));
  box.innerHTML = `
    ${catalogError ? `<div class="error">读取市场清单失败：${escapeHtml(catalogError)}</div>` : ""}
    <div class="market-tools">
      <button class="btn primary" id="plugin-import-open">导入安装</button>
      <span class="muted" id="plugin-import-msg">${escapeHtml(marketState.msg)}</span>
    </div>
    <div class="card market-list-card">
      <div class="card-title">发现列表${catalog && catalog.name ? ` · ${escapeHtml(catalog.name)}` : ""}</div>
      <div class="list">
        ${items.map((plugin, index) => `
          <div class="row market-item">
            <span class="status-dot ok"></span>
            <div class="grow">
              <div class="market-item-name">${escapeHtml(plugin.name || "未命名插件")}</div>
              <div class="muted">${escapeHtml(plugin.description || "")} ${plugin.version ? "· v" + escapeHtml(plugin.version) : ""}</div>
            </div>
            <button class="btn ${installedNames.has(plugin.name) ? "" : "primary"}" data-market-install="${index}">${installedNames.has(plugin.name) ? "重装" : "安装"}</button>
          </div>
        `).join("") || `<div class="empty">${catalog ? "市场清单为空" : "暂无可安装的插件"}</div>`}
      </div>
    </div>`;
  document.getElementById("plugin-import-open").onclick = () => {
    document.getElementById("msg-full-overlay")?.remove();
    const overlay = document.createElement("div");
    overlay.className = "msg-full-overlay";
    overlay.id = "msg-full-overlay";
    overlay.innerHTML = `
      <div class="msg-full narrow-wide">
        <div class="msg-full-head"><span>导入插件</span><button class="btn" id="plugin-import-close">关闭</button></div>
        <form class="msg-full-body text-normal" id="plugin-import-form">
          <div class="field"><label for="plugin-import-url">插件地址</label><input id="plugin-import-url" type="text" placeholder="https://…/my-plugin.wasm 或 /root/my-plugin.wasm" autocomplete="off"></div>
          <div class="field"><label for="plugin-import-sha">SHA256（可选，用于校验完整性）</label><input id="plugin-import-sha" type="text" placeholder="64 位十六进制，留空跳过校验" autocomplete="off"></div>
          <div class="hint-inline">填插件包的 HTTP(S) 地址或服务器本机路径（.wasm 文件），可选填 SHA256 校验值。</div>
          <div class="actions">
            <button class="btn primary" type="submit" id="plugin-import-btn">确认导入</button>
            <span class="hint-inline" id="plugin-import-modal-msg"></span>
          </div>
        </form>
      </div>`;
    document.body.appendChild(overlay);
    document.getElementById("plugin-import-close").onclick = () => overlay.remove();
    overlay.onclick = (event) => { if (event.target === overlay) overlay.remove(); };
    const form = document.getElementById("plugin-import-form");
    form.onsubmit = async (event) => {
      event.preventDefault();
      const url = document.getElementById("plugin-import-url").value.trim();
      const sha = document.getElementById("plugin-import-sha").value.trim();
      const msg = document.getElementById("plugin-import-modal-msg");
      const btn = document.getElementById("plugin-import-btn");
      if (!url) { msg.textContent = "先填插件地址"; return; }
      if (sha && !/^[0-9a-fA-F]{64}$/.test(sha)) { msg.textContent = "SHA256 要 64 位十六进制"; return; }
      btn.disabled = true;
      msg.textContent = "正在下载安装…";
      try {
        const r = await api("/auth/market/import", { method: "POST", body: JSON.stringify({ url, sha256: sha }) });
        msg.textContent = `已安装 ${r.file || ""}，正在重载…`;
        marketState.msg = msg.textContent;
        setTimeout(() => { overlay.remove(); renderApp(); }, 1200);
      } catch (error) {
        msg.textContent = `导入失败：${error.message}`;
        btn.disabled = false;
      }
    };
  };
  document.querySelectorAll("[data-market-install]").forEach((button) => {
    button.onclick = async () => {
      const plugin = items[Number(button.dataset.marketInstall)];
      if (!plugin) return;
      if (plugin.sha256 && !/^[0-9a-fA-F]{64}$/.test(String(plugin.sha256))) {
        return alert("清单里的 SHA256 格式不对，拒绝安装");
      }
      button.disabled = true;
      button.textContent = "安装中…";
      try {
        // 整包条目带 files 数组（manifest + wasm + setup 资产），单文件条目走旧格式
        const payload = Array.isArray(plugin.files) && plugin.files.length
          ? { name: plugin.name || "", files: plugin.files, install: plugin.install || null }
          : { url: plugin.url, sha256: plugin.sha256 || "", name: plugin.file || "" };
        const r = await api("/auth/market/install", { method: "POST", body: JSON.stringify(payload) });
        button.textContent = (r && r.installedVia === "setup-only") ? "扫码组件已安装" : "已安装";
        setTimeout(() => renderApp(), 1200);
      } catch (error) {
        alert(`安装失败：${error.message}`);
        button.disabled = false;
        button.textContent = "安装";
      }
    };
  });
}

async function renderSettings() {
  shell(`
    ${pageHead("设置", "配置、备份、magpie、模型与关于")}
    <div class="settings-tabs">
      ${settingPages.map((page) => `<button class="btn ${page === state.setting ? "primary" : ""}" data-setting="${page}">${settingLabel(page)}</button>`).join("")}
    </div>
    <div id="setting-content" class="settings-content">加载中…</div>`);
  document.querySelectorAll("[data-setting]").forEach((button) => {
    button.onclick = async () => {
      state.setting = button.dataset.setting;
      await renderSettings();
    };
  });
  await renderSettingContent();
}

async function renderSettingContent() {
  const box = document.getElementById("setting-content");
  if (!box) return;
  try {
    if (state.setting === "config") {
      // 配置不再分二级目录：直接列常用配置项。
      box.innerHTML = `
        <div id="config-tab-content">加载中…</div>`;
      await renderConfigTab();
    } else if (state.setting === "models") {
      await renderModelsTab();
    } else if (state.setting === "backup") {
      const data = await api("/auth/backup/status");
      const s = data.settings || {};
      const items = [
        ["config", "配置文件 config.toml"], ["memory", "记忆数据库"],
        ["sessions", "会话数据库"], ["logs", "运行日志"], ["knowledge", "知识/技能"],
      ];
      const selected = s.include || ["config", "memory", "sessions"];
      const autoPushOn = s.autoPush === true && s.hasToken && Boolean(s.repo);
      box.innerHTML = `
        <div class="card">
          <div class="card-title">自动备份</div>
          <div class="hint-inline">每天 04:00 UTC 自动打包到本机 state/backups，保留最近若干份。gitee 是异地副本，本地副本始终保留。</div>
          <div class="form-section" style="margin-top:14px">
            <div class="field"><label>备份内容</label>
              <div class="check-list">${items.map(([key, label]) => `<label class="form-check"><input type="checkbox" data-inc="${key}" ${selected.includes(key) ? "checked" : ""}>${label}</label>`).join("")}</div>
            </div>
            <div class="form-grid">
              <div class="field"><label for="bk-retain">保留份数</label><input id="bk-retain" type="number" min="1" max="60" value="${Number(s.retain) || 7}"></div>
              <div class="field"><label for="bk-hour">推送时间（UTC 小时，0-23）</label><input id="bk-hour" type="number" min="0" max="23" value="${Number.isInteger(s.pushHour) ? s.pushHour : 4}"></div>
            </div>
            <label class="form-check"><input type="checkbox" id="bk-auto" ${s.autoPush ? "checked" : ""}>每日自动推送 gitee</label>
            <div class="hint-inline">${s.lastPush ? `上次推送 ${escapeHtml(formatTime(s.lastPush))} · ${escapeHtml(s.lastPushStatus || "")}` : "尚无自动推送记录"}</div>
            <div class="actions"><button class="btn primary" id="bk-save">保存设置</button></div>
          </div>
        </div>
        <div class="card">
          <div class="card-title">gitee 私有仓库同步</div>
          <div class="hint-inline">仓库必须是私有。令牌只用于推送备份文件，加密存储，页面只显示首尾字符。</div>
          <div class="form-section" style="margin-top:14px">
            <div class="field"><label for="bk-repo">仓库地址（https）</label><input id="bk-repo" type="text" placeholder="https://gitee.com/owner/repo.git" value="${escapeHtml(s.repo || "")}"></div>
            <div class="form-grid">
              <div class="field"><label for="bk-token">私人令牌 ${s.hasToken ? "（已保存，留空不改）" : ""}</label><input id="bk-token" type="password" placeholder="${s.hasToken ? "留空保持不变" : "粘贴 gitee 私人令牌"}"></div>
              <div class="field"><label for="bk-password">打包密码 ${s.encrypted ? "（已设置，留空不改）" : "（可选，AES-256 加密）"}</label><input id="bk-password" type="password" placeholder="${s.encrypted ? "留空保持不变" : "设置打包密码"}"></div>
            </div>
            <div class="actions">
              <button class="btn" id="bk-save-gitee">保存凭证</button>
              ${s.hasToken ? `<button class="btn" id="bk-clear-token">清除令牌</button>` : ""}
              ${s.encrypted ? `<button class="btn" id="bk-clear-password">清除打包密码</button>` : ""}
            </div>
            <div class="note">清除打包密码后，之前加密的备份仍需原密码才能恢复。</div>
          </div>
        </div>
        <div class="card">
          <div class="card-title">立即备份</div>
          <div class="hint-inline">打包当前配置、记忆、模型与 magpie 配置，可只存本地或同时推送到 gitee。</div>
          <div class="actions" style="margin-top:14px">
            <button class="btn primary" id="bk-now">备份（本地）</button>
            <button class="btn" id="bk-now-push" ${s.hasToken && s.repo ? "" : "disabled"}>备份并推送 gitee</button>
          </div>
          <pre class="json" id="bk-output">操作结果显示在这里</pre>
        </div>
        <div class="card">
          <div class="card-title">已有备份（${(data.backups || []).length}）</div>
          <div class="list">
            ${(data.backups || []).map((b) => `
              <div class="row">
                <div class="grow"><div>${escapeHtml(b.name)}</div><div class="muted">${(b.size / 1024).toFixed(1)} KB · ${escapeHtml(formatTime(b.mtime))}</div></div>
                <div class="row-actions"><button class="btn" data-restore="${escapeHtml(b.name)}">恢复</button></div>
              </div>`).join("") || `<div class="empty">暂无备份</div>`}
          </div>
          <div class="note danger">恢复会覆盖当前 config / 记忆 / 会话，操作前会二次确认，并保留现场副本。</div>
        </div>`;

      const includeNow = () => Array.from(document.querySelectorAll("[data-inc]:checked")).map((el) => el.dataset.inc);
      const setOutput = (text) => { const el = document.getElementById("bk-output"); if (el) el.textContent = text; };
      document.getElementById("bk-save").onclick = async () => {
        try {
          await api("/auth/backup/settings", { method: "POST", body: {
            include: includeNow(),
            retain: Number(document.getElementById("bk-retain").value),
            autoPush: document.getElementById("bk-auto").checked,
            pushHour: Number(document.getElementById("bk-hour").value),
          } });
          setOutput("设置已保存");
        } catch (e) { setOutput(e.message); }
      };
      const saveCreds = async (extra = {}) => {
        try {
          await api("/auth/backup/settings", { method: "POST", body: {
            repo: document.getElementById("bk-repo").value.trim(),
            token: document.getElementById("bk-token").value,
            password: document.getElementById("bk-password").value,
            ...extra,
          } });
          await renderSettingContent();
        } catch (e) { setOutput(e.message); }
      };
      document.getElementById("bk-save-gitee").onclick = () => saveCreds();
      const clearToken = document.getElementById("bk-clear-token");
      if (clearToken) clearToken.onclick = () => saveCreds({ clearToken: true });
      const clearPassword = document.getElementById("bk-clear-password");
      if (clearPassword) clearPassword.onclick = () => saveCreds({ clearPassword: true });
      const doBackup = async (push) => {
        setOutput("正在备份（含记忆、模型文件、magpie 配置）…");
        try {
          const r = await api("/auth/backup/now", { method: "POST", body: { push, includeMagpie: true } });
          setOutput([r.sources_text, r.output, r.error].filter(Boolean).join("\n") || "完成");
          await renderSettingContent();
        } catch (e) { setOutput(e.message); }
      };
      document.getElementById("bk-now").onclick = () => doBackup(false);
      const pushBtn = document.getElementById("bk-now-push");
      if (pushBtn) pushBtn.onclick = () => doBackup(true);
      document.querySelectorAll("[data-restore]").forEach((btn) => {
        btn.onclick = async () => {
          const name = btn.dataset.restore;
          if (!confirm(`恢复 ${name}？\n会覆盖当前 config / 记忆 / 会话，建议先做一次本地备份。`)) return;
          setOutput(`正在恢复 ${name}…`);
          try {
            const r = await api("/auth/backup/restore", { method: "POST", body: { name } });
            setOutput([r.output, r.error].filter(Boolean).join("\n") || "恢复完成，请刷新页面");
          } catch (e) { setOutput(e.message); }
        };
      });
    } else if (state.setting === "magpie") {
      box.innerHTML = `
        <div class="card">
          <div class="card-title" style="display:flex;align-items:center;justify-content:space-between">
            <span>magpie 模型网关</span>
            <a class="btn" id="magpie-open" href="/magpie-web/" target="_blank" rel="noopener noreferrer">配置 API</a>
          </div>
          <div class="muted">在配置 API 里登录各家模型账号、配置额度和路由组；路由组会自动出现在「模型」页签的勾选列表。</div>
        </div>`;
      const link = document.getElementById("magpie-open");
      if (link) {
        link.addEventListener("click", (event) => {
          event.preventDefault();
          const popup = window.open("/magpie-web/", "_blank");
          if (!popup) window.location.href = "/magpie-web/";
        });
      }
    } else if (state.setting === "team") {
      await renderTeamTab();
    } else if (state.setting === "about") {
      await renderAboutTab(box);
    }
  } catch (error) {
    box.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`;
  }
}

async function renderAboutTab(box) {
  let info;
  try {
    info = await api("/auth/update/status");
  } catch (error) {
    box.innerHTML = `<div class="error">读取更新状态失败：${escapeHtml(error.message)}</div>`;
    return;
  }
  // 探测结果优先：check 按钮探测成功后把结果存进 state.updateInfo，
  // 这里再拉一次不带 probe 的 status 会把 remote/hasUpdate 抹掉，
  // 「下载更新」按钮刚出现就消失。
  if (state.updateInfo && state.updateInfo.probed && !info.probed) {
    info = { ...info, ...state.updateInfo, sources: info.sources };
  }
  state.updateInfo = info;
  await refreshUpdateBanner();
  // 进「关于」页时如果还没探测过，后台异步探一次。探测完「下载更新」按钮
  // 自动出现 —— 之前只有「检查更新」，用户得自己点才知道有没有新版。
  if (info.available && !info.probed && !state.updateProbing) {
    state.updateProbing = true;
    const src = state.updateSource || "";
    api(`/auth/update/status?probe=1${src ? `&source=${encodeURIComponent(src)}` : ""}`, { timeoutMs: 300000 })
      .then((probe) => {
        state.updateInfo = probe || null;
        return renderAboutTab(box);
      })
      .catch(() => {})
      .finally(() => { state.updateProbing = false; });
  }
  const sources = Array.isArray(info.sources) ? info.sources : [];
  const currentSource = state.updateSource || (sources[0] && sources[0].id) || "";
  const statusText = info.state === "pending"
    ? `新版 ${escapeHtml(info.pending || info.remote || "")} 已下载并校验，等待重启生效`
    : info.hasUpdate
      ? `可更新到 ${escapeHtml(info.remote || "")}`
      : info.probed
        ? "当前已是最新版本"
        : info.available ? "正在查有没有新版…" : "本版本未安装热更新组件";
  const actions = info.available && info.state !== "pending" && info.hasUpdate
    ? `<button class="btn primary" id="about-download">下载更新</button>`
    : "";
  const applying = info.available && info.state === "pending"
    ? `<button class="btn primary" id="about-apply">重启生效</button><button class="btn" id="about-cancel">取消更新</button>`
    : "";
  // 更新源二选一：按钮直接切，不让客户去猜该填哪个 raw 地址。
  const sourceButtons = sources.map((s) => `
    <button class="btn${s.id === currentSource ? " primary" : ""}" data-update-source="${escapeHtml(s.id)}"
      title="${escapeHtml(s.url)}">${escapeHtml(s.label)}</button>`).join("");
  box.innerHTML = `
    <div class="card">
      <div class="card-title">小满版本与更新</div>
      <div class="hint-inline">${statusText}</div>
      <div class="list" style="margin-top:14px">
        <div class="row"><span class="grow">当前版本</span><span class="tag">${escapeHtml(info.current || "-")}</span></div>
        <div class="row"><span class="grow">可更新版本</span><span class="tag">${escapeHtml(info.remote || "-")}</span></div>
        <div class="row"><span class="grow">更新状态</span><span class="tag">${escapeHtml(info.state || "idle")}</span></div>
        <div class="row"><span class="grow">说明</span><span>${escapeHtml(info.message || "-")}</span></div>
      </div>
      <div class="actions">
        <button class="btn" id="about-check">检查更新</button>
      </div>
    </div>
    <div class="card">
      <div class="card-title">更新源</div>
      <div class="hint-inline">选一个源去查有没有新版。进这个页面会自动探一次（只拉 VERSION，比版本号，几十秒内出结果）；也可以点「检查更新」手动再探。</div>
      <div class="actions" style="margin-top:10px">${sourceButtons}</div>
      <div class="field" style="margin-top:10px"><label for="about-update-url">自定义更新源地址（留空用上面选中的）</label><input id="about-update-url" type="text" placeholder="https://gitee.com/ikyz/xiaoman/raw/main/updates"></div>
      <div class="actions">${actions}${applying}</div>
      <div class="hint-inline" id="about-update-msg">${escapeHtml(state.updateMessage || "")}</div>
      <div id="update-progress-wrap" class="update-progress" hidden>
        <div class="hint-inline" id="update-progress-label">准备下载…</div>
        <div class="progress-track"><div id="update-progress-bar" class="progress-bar"></div></div>
      </div>
      <pre class="json" id="about-update-output">${escapeHtml(state.updateOutput || "操作结果显示在这里")}</pre>
    </div>`;
  const setMsg = (text) => {
    state.updateMessage = text;
    const el = document.getElementById("about-update-msg");
    if (el) el.textContent = text;
  };
  const setOutput = (text) => {
    state.updateOutput = text;
    const el = document.getElementById("about-update-output");
    if (el) el.textContent = text;
  };
  // 选中的源 id：优先用户点的按钮，其次 localStorage 记住的上次选择。
  const sourceId = currentSource;
  const sourceUrl = (sources.find((s) => s.id === sourceId) || {}).url || "";
  // 自定义地址框预填当前源的地址，用户改了就是自定义源。
  const urlInput = document.getElementById("about-update-url");
  if (urlInput && !urlInput.value) urlInput.value = sourceUrl;
  document.querySelectorAll("[data-update-source]").forEach((button) => {
    button.onclick = () => {
      const id = button.dataset.updateSource;
      state.updateSource = id;
      try { localStorage.setItem(UPDATE_SOURCE_KEY, id); } catch {}
      const preset = (sources.find((s) => s.id === id) || {}).url || "";
      const input = document.getElementById("about-update-url");
      if (input) input.value = preset;
      renderAboutTab(box);
    };
  });
  const check = document.getElementById("about-check");
  if (check) check.onclick = async () => {
    check.disabled = true;
    check.textContent = "检查中…";
    setMsg("正在连源上查版本…慢源可能要等一会儿。");
    setOutput("");
    try {
      // 探测会拉 21 个文件的清单（含大 bin），源慢时要给足超时；
      // 这里不用网关默认的 30 秒，否则必然先超时。
      const probe = await api(`/auth/update/status?probe=1&source=${encodeURIComponent(sourceId)}`, { timeoutMs: 300000 });
      state.updateInfo = probe;
      if (probe.probeError) setMsg(`检查完成，但源连接有问题：${probe.probeError}`);
      else if (probe.hasUpdate) setMsg(`发现新版 ${probe.remote || ""}，点「下载更新」获取。`);
      else setMsg("当前已是最新版本。");
      setOutput(JSON.stringify(probe, null, 2));
      await renderAboutTab(box);
    } catch (error) {
      setMsg(`检查失败：${error.message}`);
      setOutput(error.message);
      check.disabled = false;
      check.textContent = "检查更新";
    }
  };
  const download = document.getElementById("about-download");
  if (download) download.onclick = () => runUpdateDownload(download, setMsg, setOutput, () => renderAboutTab(box));
  const apply = document.getElementById("about-apply");
  if (apply) apply.onclick = applyUpdateWithConfirm;
  const cancel = document.getElementById("about-cancel");
  if (cancel) cancel.onclick = async () => {
    cancel.disabled = true;
    try {
      await api("/auth/update/cancel", { method: "POST" });
      state.updateMessage = "已取消待应用更新。";
      await renderAboutTab(box);
    } catch (error) {
      setMsg(`取消失败：${error.message}`);
      cancel.disabled = false;
    }
  };
  // 切走页面再回来时，如果后台还在下载，恢复进度条显示并继续轮询到完成。
  // 下载本身是 setsid 后台进程，跟页面无关；这里只恢复「看」的部分。
  resumeUpdateProgress(box, setMsg, setOutput);
}

// 回到「关于」页时恢复进度显示：后台下载不依赖页面，但前端轮询会随页面切走停止。
// 查一次 progress，downloading 就起定时器持续刷新，done/error 时停表并刷新状态。
async function resumeUpdateProgress(box, setMsg, setOutput) {
  let p;
  try { p = await api("/auth/update/progress", { timeoutMs: 15000 }); } catch { return; }
  if (!p || p.status !== "downloading") return;
  if (window._xmProgressTimer) clearInterval(window._xmProgressTimer);
  const fmtSpeed = (bps) => {
    const n = Number(bps) || 0;
    if (n <= 0) return "计算中…";
    if (n < 1024) return `${Math.round(n)} B/s`;
    if (n < 1048576) return `${(n / 1024).toFixed(0)} KB/s`;
    return `${(n / 1048576).toFixed(1)} MB/s`;
  };
  const paint = (q) => {
    const wrap = document.getElementById("update-progress-wrap");
    const bar = document.getElementById("update-progress-bar");
    const label = document.getElementById("update-progress-label");
    const pct = Math.max(0, Math.min(100, Number(q.pct) || 0));
    if (wrap && wrap.isConnected) {
      wrap.hidden = false;
      if (bar) bar.style.width = `${pct}%`;
      if (label) label.textContent = `${pct}% · ${q.message || "下载中"} · 速度 ${fmtSpeed(q.speed)}`;
    }
    if (setOutput && q.total > 0) {
      const done = Number(q.done) || 0, total = Number(q.total) || 0;
      const speed = Number(q.speed) || 0;
      let eta = "";
      if (speed > 0 && total > done) {
        const sec = Math.round((total - done) / speed);
        eta = sec >= 60 ? ` · 还需约 ${Math.ceil(sec / 60)} 分钟` : ` · 还需约 ${sec} 秒`;
      }
      setOutput(`已下载 ${(done/1048576).toFixed(1)} / ${(total/1048576).toFixed(1)} MB\n下载速度 ${fmtSpeed(speed)}${eta}\n${q.message || ""}\n文件：${q.file || ""}`);
    }
  };
  paint(p);
  window._xmProgressTimer = setInterval(async () => {
    let q;
    try { q = await api("/auth/update/progress", { timeoutMs: 15000 }); } catch { return; }
    paint(q);
    if (q.status === "done" || q.status === "error") {
      clearInterval(window._xmProgressTimer);
      window._xmProgressTimer = null;
      if (setMsg) setMsg(q.status === "done"
        ? `新版 ${q.pending || ""} 已下载校验，点击「重启生效」才会中断服务。`
        : `下载失败：${q.message || "详情见 download.log"}`);
      try { await renderAboutTab(box); } catch {}
    }
  }, 2000);
}

async function renderConfigTab() {
  const box = document.getElementById("config-tab-content");
  if (!box) return;
  // 配置页只留人设编辑。只读配置总览、记忆 / 原始数据 / 日志这些调试子页已按要求去掉。
  box.innerHTML = `
    <div class="card" id="persona-card"><div class="card-title">人设</div><div id="persona-editor">加载中…</div></div>`;
  await renderPersonaEditor();
}

// 人设编辑器：左边列表（新建 / 删除），右边标题 + 正文编辑框 + 保存。
// 人设存网关侧，所有会话共用这一份库；具体哪个会话用哪个人设，在对话页的
// 「团队」旁边的下拉框里选。
async function renderPersonaEditor() {
  const box = document.getElementById("persona-editor");
  if (!box) return;
  const personas = Object.values(state.personas || {});
  let selected = state.personaEditing || (personas[0]?.id || "");
  if (!personas.some((p) => p.id === selected)) selected = personas[0]?.id || "";
  state.personaEditing = selected;
  const current = selected ? state.personas[selected] : null;

  box.innerHTML = `
    <div class="persona-layout">
      <div class="persona-list">
        <button class="btn primary mini" id="persona-new">新建</button>
        ${personas.map((p) => `<button class="btn mini persona-pick ${p.id === selected ? "primary" : ""}" data-persona-pick="${escapeHtml(p.id)}">${escapeHtml(p.title)}</button>`).join("")}
        ${personas.length ? "" : `<div class="muted">还没有人设。点「新建」创建第一个。</div>`}
      </div>
      <div class="persona-editor">
        ${current ? `
          <div class="field"><label for="persona-title">标题</label><input id="persona-title" value="${escapeHtml(current.title)}" placeholder="例如：编程"></div>
          <div class="field"><label for="persona-content">人设提示词（写给模型看的话）</label>
            <textarea id="persona-content" class="persona-textarea" placeholder="你是一名资深后端工程师……">${escapeHtml(current.content)}</textarea></div>
          <div class="actions">
            <button class="btn primary" id="persona-save">保存</button>
            <button class="btn danger" id="persona-delete">删除</button>
            <span class="hint-inline" id="persona-msg"></span>
          </div>
          <div class="hint-inline">人设是加在模型 system prompt 之上的一层角色设定，不替换系统本身的人设。切换后下一条消息生效，同一人设不会反复注入，历史里只留一份。</div>
        ` : `<div class="empty">左边点「新建」建一个人设。</div>`}
      </div>
    </div>`;

  const setMsg = (text) => {
    const msg = document.getElementById("persona-msg");
    if (msg) msg.textContent = text;
  };
  box.querySelectorAll("[data-persona-pick]").forEach((btn) => {
    btn.onclick = async () => {
      state.personaEditing = btn.dataset.personaPick;
      await renderPersonaEditor();
    };
  });
  const newBtn = document.getElementById("persona-new");
  if (newBtn) {
    newBtn.onclick = async () => {
      const title = (prompt("新人设的标题（例如：编程、攻防、文案）") || "").trim();
      if (!title) return;
      const content = window.prompt(`给「${title}」写一段人设提示词：`, "你是一名经验丰富的") || "";
      if (!content.trim()) return;
      try {
        await api("/auth/personas", { method: "POST", body: { title, content } });
        await loadPersonas();
        state.personaEditing = title;
        await renderPersonaEditor();
      } catch (error) {
        setMsg(`新建失败：${error.message}`);
      }
    };
  }
  const saveBtn = document.getElementById("persona-save");
  if (saveBtn) {
    saveBtn.onclick = async () => {
      const title = (document.getElementById("persona-title")?.value || "").trim();
      const content = document.getElementById("persona-content")?.value || "";
      if (!title) { setMsg("标题不能为空"); return; }
      if (!content.trim()) { setMsg("人设内容不能为空"); return; }
      saveBtn.disabled = true;
      try {
        await api("/auth/personas", { method: "POST", body: { id: selected, title, content } });
        await loadPersonas();
        setMsg("已保存");
      } catch (error) {
        setMsg(`保存失败：${error.message}`);
      } finally {
        saveBtn.disabled = false;
      }
    };
  }
  const delBtn = document.getElementById("persona-delete");
  if (delBtn) {
    delBtn.onclick = async () => {
      if (!confirm(`删除人设「${current.title}」？引用它的会话会退回默认人设。`)) return;
      try {
        await api(`/auth/personas/${encodeURIComponent(selected)}`, { method: "DELETE" });
        state.personaEditing = "";
        await loadPersonas();
        await renderPersonaEditor();
      } catch (error) {
        setMsg(`删除失败：${error.message}`);
      }
    };
  }
}

// 模型在线状态点位：online 绿点、offline 红点、needkey 黄点（地址通但缺 Key）、unknown 灰点。
function reachBadge(status) {
  if (status === "online") return `<span class="reach on" title="接口可连接">●</span>`;
  if (status === "offline") return `<span class="reach off" title="接口连不上或 Key 无效">●</span>`;
  if (status === "needkey") return `<span class="reach warn" title="地址可连接，但未设置 API Key">●</span>`;
  return `<span class="reach unk" title="未检测">●</span>`;
}

// 模型管理弹窗：获取模型（拉 /v1/models）→ 测试（逐个探活）→ 多选保存。
// 多选 = 每个模型登记成独立自定义模型并全部启用（前台切换器出现多个模型）；
// 分组另用「自定义分组」卡片建（走 /auth/models/group 接口）。
async function openModelManageOverlay(ref, row, onSaved) {
  document.getElementById("model-manage-overlay")?.remove();
  const [family, alias] = ref.split(".");
  const overlay = document.createElement("div");
  overlay.className = "msg-full-overlay";
  overlay.id = "model-manage-overlay";
  overlay.innerHTML = `
    <div class="msg-full narrow-wide">
      <div class="msg-full-head"><span>管理模型 <code>${escapeHtml(ref)}</code></span><button class="btn" id="mm-close">关闭</button></div>
      <div class="msg-full-body text-normal">
        <div class="actions">
          <button class="btn primary" id="mm-fetch">获取模型</button>
          <button class="btn" id="mm-select-all">全选</button>
          <button class="btn" id="mm-select-none">反选</button>
          <button class="btn" id="mm-test-all">测试已选</button>
          <span class="hint-inline" id="mm-status"></span>
        </div>
        <div class="hint-inline">从接口拉取可用模型列表，勾选一个或多个。勾选的每个模型都会登记到这家供应商名下并启用，出现在对话页切换器里。</div>
        <div class="field"><label for="mm-manual">接口没开放模型列表时手填（回车添加）</label>
          <input id="mm-manual" placeholder="例如 gpt-4o-mini 或 qwen2.5:14b"></div>
        <div class="list list-scroll" id="mm-list">
          <div class="empty">还没获取。点「获取模型」拉取这家服务商的可用列表。</div>
        </div>
        <div class="hint-inline" id="mm-test-result"></div>
        <div class="actions"><button class="btn primary" id="mm-save" disabled>添加并启用勾选的模型</button>
        <span class="hint-inline" id="mm-save-status"></span></div>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.getElementById("mm-close").onclick = () => overlay.remove();
  overlay.onclick = (event) => { if (event.target === overlay) overlay.remove(); };

  const status = (text) => { document.getElementById("mm-status").textContent = text; };
  const picked = new Set();
  const probes = new Map();
  const saveBtn = document.getElementById("mm-save");
  const listEl = document.getElementById("mm-list");
  let models = [];

  const renderList = () => {
    if (!models.length) {
      listEl.innerHTML = `<div class="empty">还没获取。点「获取模型」拉取这家服务商的可用列表。</div>`;
      return;
    }
    listEl.innerHTML = models.map((name) => {
      const pr = probes.get(name);
      const dot = pr ? reachBadge(pr.status) : `<span class="reach unk" title="未测试">●</span>`;
      const detail = pr ? (pr.status === "online" ? "可连接" : pr.status === "needkey" ? "缺 API Key" : `连不上${pr.detail ? `：${escapeHtml(pr.detail)}` : ""}`) : "";
      return `<label class="row pick-row">
        <input type="checkbox" data-mm-pick="${escapeHtml(name)}" ${picked.has(name) ? "checked" : ""}>
        <div class="grow">
          <div>${dot} <code>${escapeHtml(name)}</code> ${name === row.modelRaw ? `<span class="tag on">当前填写</span>` : ""}</div>
          ${detail ? `<div class="muted">${detail}</div>` : ""}
        </div>
        <button class="btn" type="button" data-mm-test="${escapeHtml(name)}">测试</button>
      </label>`;
    }).join("");
    listEl.querySelectorAll("[data-mm-pick]").forEach((cb) => {
      cb.onchange = () => {
        if (cb.checked) picked.add(cb.dataset.mmPick); else picked.delete(cb.dataset.mmPick);
        saveBtn.disabled = picked.size === 0;
      };
    });
    listEl.querySelectorAll("[data-mm-test]").forEach((btn) => {
      btn.onclick = async () => {
        const name = btn.dataset.mmTest;
        btn.disabled = true;
        document.getElementById("mm-test-result").textContent = `正在测试 ${name}…`;
        try {
          const result = await api("/auth/models/probe-model", { method: "POST", timeoutMs: 45000, body: JSON.stringify({
            family, alias, uri: row.uriRaw, model: name,
          }) });
          probes.set(name, result);
          document.getElementById("mm-test-result").textContent = `${name}：${result.status === "online" ? (result.stream_adapted ? "可连接（已自动启用流式适配）" : "可连接") : result.status === "needkey" ? "地址通但缺 API Key" : `连不上${result.detail ? "：" + result.detail : ""}`}`;
        } catch (error) {
          probes.set(name, { status: "offline", detail: error.message });
          document.getElementById("mm-test-result").textContent = `${name}：检测失败（${error.message}）`;
        }
        // 按钮一定要恢复可点：请求挂住时这一行执行不到，客户就再也没法测第二次。
        btn.disabled = false;
        renderList();
      };
    });
  };
  renderList();

  // 手填模型名（接口不开放 /models 的站点）
  document.getElementById("mm-manual").onkeydown = (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const name = event.target.value.trim();
    if (!name) return;
    if (!models.includes(name)) models.unshift(name);
    event.target.value = "";
    picked.add(name);
    saveBtn.disabled = false;
    renderList();
  };

  document.getElementById("mm-fetch").onclick = async () => {
    status("获取中…");
    try {
      const result = await api("/auth/models/list-remote", { method: "POST", body: JSON.stringify({
        family, alias, uri: row.uriRaw, model: row.modelRaw,
      }) });
      if (!result.ok) { status(result.error || "获取失败"); return; }
      models = result.models;
      if (result.current && models.includes(result.current)) picked.add(result.current);
      saveBtn.disabled = picked.size === 0;
      status(`拿到 ${models.length} 个模型`);
      renderList();
    } catch (error) { status(`获取失败：${error.message}`); }
  };

  document.getElementById("mm-select-all").onclick = () => {
    models.forEach((name) => picked.add(name));
    saveBtn.disabled = picked.size === 0;
    renderList();
  };
  document.getElementById("mm-select-none").onclick = () => {
    models.forEach((name) => { if (picked.has(name)) picked.delete(name); else picked.add(name); });
    saveBtn.disabled = picked.size === 0;
    renderList();
  };

  let testAllRunning = false;
  document.getElementById("mm-test-all").onclick = async () => {
    if (testAllRunning) { status("正在测试中，等这一轮跑完"); return; }
    if (!picked.size) { status("先勾选要测试的模型"); return; }
    const names = [...picked];
    const testAllBtn = document.getElementById("mm-test-all");
    testAllRunning = true;
    testAllBtn.disabled = true;
    document.getElementById("mm-test-result").textContent = `正在测试 ${names.length} 个模型…`;
    let online = 0;
    try {
      for (const name of names) {
        try {
          const result = await api("/auth/models/probe-model", { method: "POST", timeoutMs: 45000, body: JSON.stringify({
            family, alias, uri: row.uriRaw, model: name,
          }) });
          probes.set(name, result);
          if (result.status === "online") online++;
        } catch (error) {
          probes.set(name, { status: "offline", detail: error.message });
        }
        renderList();
      }
      document.getElementById("mm-test-result").textContent = `测试完成：${online}/${names.length} 可连接`;
    } finally {
      testAllRunning = false;
      testAllBtn.disabled = false;
    }
  };

  saveBtn.onclick = async () => {
    if (!picked.size) return;
    document.getElementById("mm-save-status").textContent = "保存中…";
    try {
      const result = await api("/auth/models/save-multi", { method: "POST", body: JSON.stringify({
        agent: state.agent, models: [...picked], groupBase: alias, family, alias,
      }) });
      document.getElementById("mm-save-status").textContent = "";
      overlay.remove();
      if (result.mode === "multi") {
        alert(`已添加 ${result.saved.length} 个模型并启用${result.selected ? `，当前对话模型已切到 ${result.selected}` : ""}`);
      } else {
        alert(`已切换到 ${result.value}`);
      }
      onSaved && onSaved();
    } catch (error) {
      document.getElementById("mm-save-status").textContent = `保存失败：${error.message}`;
    }
  };
}

// 新建分组弹窗：成员来自各供应商旗下已登记的模型，每行显示「供应商名 · 模型名」。
function openGroupOverlay(allModels, groups, onSaved) {
  document.getElementById("group-overlay")?.remove();
  const overlay = document.createElement("div");
  overlay.className = "msg-full-overlay";
  overlay.id = "group-overlay";
  const picked = new Set();
  overlay.innerHTML = `
    <div class="msg-full narrow-wide">
      <div class="msg-full-head"><span>新建分组</span><button class="btn" id="go-close">关闭</button></div>
      <div class="msg-full-body text-normal">
        <div class="field"><label for="go-name">分组名（英文/数字/短横线）</label><input id="go-name" placeholder="例如 my-fallback"></div>
        <div class="field"><label for="go-routing">切换策略</label><select id="go-routing">
          <option value="order">order：按勾选顺序，前一个失败换下一个</option>
          <option value="fast">fast：谁响应快用谁</option>
          <option value="free">free：优先免费额度</option>
          <option value="cheap">cheap：优先便宜</option>
        </select></div>
        <div class="hint-inline">成员模型（按切换顺序勾选，至少 2 个）</div>
        <div class="list list-scroll" id="go-list">
          ${allModels.map((m) => `
            <label class="row"><input type="checkbox" data-go-member="${escapeHtml(m.value)}"><div class="grow"><div>${escapeHtml(m.providerName)} · ${escapeHtml(m.model)}</div><div class="muted">${escapeHtml(m.value)}</div></div></label>`).join("") || `<div class="empty">还没有可用模型，先在供应商的「模型」弹窗里添加</div>`}
        </div>
        <div class="hint-inline">已有分组：${groups.length ? groups.map((g) => escapeHtml(g.name || g.id)).join("、") : "无"}</div>
        <div class="actions"><button class="btn primary" id="go-save">创建分组</button>
        <span class="hint-inline" id="go-status"></span></div>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.getElementById("go-close").onclick = () => overlay.remove();
  overlay.onclick = (event) => { if (event.target === overlay) overlay.remove(); };
  overlay.querySelectorAll("[data-go-member]").forEach((cb) => {
    cb.onchange = () => { if (cb.checked) picked.add(cb.dataset.goMember); else picked.delete(cb.dataset.goMember); };
  });
  document.getElementById("go-save").onclick = async () => {
    const members = [...picked];
    if (members.length < 2) { document.getElementById("go-status").textContent = "至少勾选 2 个成员模型"; return; }
    document.getElementById("go-status").textContent = "创建中…";
    try {
      await api("/auth/models/group", { method: "POST", body: JSON.stringify({
        name: document.getElementById("go-name").value.trim(),
        models: members.join(","),
        routing: document.getElementById("go-routing").value,
      }) });
      overlay.remove();
      onSaved && onSaved();
    } catch (error) { document.getElementById("go-status").textContent = `失败：${error.message}`; }
  };
}

async function renderModelsTab() {
  const box = document.getElementById("setting-content");
  if (!box) return;
  const statusUrl = `/auth/models/status?agent=${encodeURIComponent(state.agent)}`;
  let data = {};
  try { data = await api(statusUrl); } catch (error) {
    box.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`;
    return;
  }
  const custom = data.custom || [];
  const groups = data.groups || [];
  const checkedSet = new Set(data.checked || []);
  const current = state.modelProvider || data.current || "";
  const isChecked = (value, fallback) => checkedSet.size === 0 ? fallback !== false : checkedSet.has(value);
  const pickRows = [
    ...custom.map((m) => ({
      value: m.value,
      title: m.label,
      detail: [m.value, m.model || "未设模型", m.uri || "未设地址",
        m.wireApi === "responses" ? "Responses 协议" : "Chat Completions 协议",
        m.hasKey ? "密钥已设置" : "无密钥"].join(" · "),
      current: m.value === current,
      checked: isChecked(m.value, m.checked),
      kind: "custom",
      modelRaw: m.model || "",
      uriRaw: m.uri || "",
      hasKey: m.hasKey,
      reach: m.reach || "unknown",
      reachName: m.reachName || "",
      reachDetail: m.reachDetail || "",
    })),
    ...groups.map((g) => ({
      value: g.provider,
      title: `${g.name || g.id}`,
      detail: [`路由组 ${g.id}`, g.models || "", g.routing || "order"].filter(Boolean).join(" · "),
      current: g.provider === current,
      checked: isChecked(g.provider, g.checked),
      kind: "group",
    })),
  ];
  // 供应商制：同 family 且同接口地址的自定义模型归到同一家供应商。
  // 供应商名优先取「只填了地址还没选模型」的那个别名（添加供应商时创建的占位条目）。
  const providers = new Map();
  for (const m of custom) {
    const [pFamily, pAlias] = String(m.value || "").split(".");
    const pKey = `${pFamily}|${m.uri || ""}`;
    if (!providers.has(pKey)) providers.set(pKey, { ref: m.value, name: pAlias, family: pFamily, models: [], reach: m.reach || "unknown", uri: m.uri || "", reachDetail: m.reachDetail || "" });
    const provider = providers.get(pKey);
    if (m.model && m.model !== "PLACEHOLDER__PENDING") {
      provider.models.push({ value: m.value, model: m.model, label: m.label, checked: m.checked, current: m.current });
    } else {
      // 占位条目就是供应商本尊，引用和名字以它为准
      provider.ref = m.value;
      provider.name = pAlias;
    }
    if (m.reach && m.reach !== "unknown") { provider.reach = m.reach; provider.reachDetail = m.reachDetail || ""; }
  }
  const providerRows = [...providers.values()].map((provider) => ({
    ...provider,
    checked: provider.models.some((m) => m.checked) || (provider.models.length === 0 && isChecked(provider.ref, false)),
    current: provider.models.some((m) => m.current) || (provider.models.length === 0 && provider.ref === current),
  }));
  const providerList = providerRows.map((provider) => `
    <label class="row pick-row">
      <input type="checkbox" data-toggle-provider="${escapeHtml(provider.ref)}" ${provider.checked ? "checked" : ""}>
      <div class="grow">
        <div>${reachBadge(provider.reach)} <strong>${escapeHtml(provider.name)}</strong> <span class="muted">（${escapeHtml(provider.family)}）</span>${provider.current ? `<span class="tag on">当前</span>` : ""}</div>
        <div class="muted">${escapeHtml(provider.uri || "未设地址")} · ${provider.models.length ? `${provider.models.length} 个模型` : "还没选模型，点「模型」获取"}</div>
        <div class="muted reach-info">${provider.reach === "online" ? "接口可连接" : provider.reach === "needkey" ? "地址可连接，但未设置 API Key" : provider.reach === "offline" ? `连不上${provider.reachDetail ? `：${escapeHtml(provider.reachDetail)}` : ""}` : ""}</div>
      </div>
      <div class="row-actions">
        <button class="btn" type="button" data-manage-model="${escapeHtml(provider.ref)}" data-model="${escapeHtml(provider.models[0]?.model || "")}" data-uri="${escapeHtml(provider.uri || "")}">模型</button>
        <button class="btn" type="button" data-edit-model="${escapeHtml(provider.ref)}" data-model="${escapeHtml(provider.models[0]?.model || "")}" data-uri="${escapeHtml(provider.uri || "")}">编辑</button>
        <button class="btn danger" type="button" data-remove-model="${escapeHtml(provider.ref)}">删除</button>
      </div>
    </label>`).join("") || `<div class="empty">还没有模型供应商，先在上面添加</div>`;
  const groupList = groups.map((g) => `
    <label class="row pick-row">
      <input type="checkbox" data-toggle-model="${escapeHtml(g.provider)}" ${g.checked ? "checked" : ""}>
      <div class="grow">
        <div>${escapeHtml(g.name || g.id)} <span class="muted">（路由组）</span>${g.provider === current ? `<span class="tag on">当前</span>` : ""}</div>
        <div class="muted">${escapeHtml([g.models || "", g.routing || "order"].filter(Boolean).join(" · "))}</div>
      </div>
    </label>`).join("") || "";
  box.innerHTML = `
    <div class="card">
      <div class="card-title">添加模型供应商</div>
      <div class="hint-inline">填服务商的接口地址和 Key。添加后点它的「模型」按钮拉取模型列表，勾选启用。</div>
      <form id="custom-model-form">
        <div class="field"><label for="cm-family">类型</label><select id="cm-family">
          <option value="openai">OpenAI 兼容（本地/第三方）</option>
          <option value="anthropic">Anthropic 兼容</option>
          <option value="ollama">Ollama</option>
        </select></div>
        <div class="field"><label for="cm-alias">供应商名（小写字母/数字/下划线）</label><input id="cm-alias" placeholder="例如 myapi" required></div>
        <div class="field"><label for="cm-uri">接口地址（填服务商给的 Base URL）</label><input id="cm-uri" placeholder="https://api.example.com/v1" required></div>
        <div class="hint-inline">填 <code>https://xxx/v1</code> 即可。Chat Completions 和 Responses 协议会自动识别。</div>
        <div class="field"><label for="cm-key">API Key（可选，保存后不回显）</label><input id="cm-key" type="password" placeholder="本地模型可留空"></div>
        <div class="actions"><button class="btn primary" type="submit">添加供应商</button>
        <span class="hint-inline" id="cm-status"></span></div>
      </form>
    </div>
    <div class="card" id="edit-model-card" hidden>
      <div class="card-title">编辑供应商 <code id="em-ref"></code></div>
      <div class="hint-inline">名称和类型不允许修改。API Key 留空表示保持原值。模型在「模型」弹窗里管理。</div>
      <form id="edit-model-form">
        <div class="field"><label>名称 / 类型</label><input id="em-family" disabled></div>
        <div class="field"><label for="em-uri">接口地址（Base URL 或完整地址）</label><input id="em-uri" placeholder="https://api.example.com/v1" required></div>
        <div class="field"><label for="em-key">API Key（留空保持原值）</label><input id="em-key" type="password" placeholder="留空则不修改"></div>
        <div class="actions"><button class="btn primary" type="submit">保存修改</button>
        <button class="btn" type="button" id="em-cancel">取消</button>
        <span class="hint-inline" id="em-status"></span></div>
      </form>
    </div>
    <div class="card">
      <div class="card-title card-head"><span>模型供应商</span>
        <button class="btn" type="button" id="open-group-overlay">新建分组</button>
      </div>
      <div class="hint-inline">勾选=启用这家供应商的模型（出现在对话页切换器），取消勾选=旗下模型全部禁用。点「模型」管理旗下模型列表。</div>
      <div class="list pick-list">${providerList}</div>
      ${groupList ? `<div class="hint-inline">路由组</div><div class="list pick-list">${groupList}</div>` : ""}
      <div class="hint-inline">当前对话模型：<code>${escapeHtml(current || "-")}</code></div>
    </div>`;
  const setStatus = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  document.getElementById("custom-model-form").onsubmit = async (event) => {
    event.preventDefault();
    setStatus("cm-status", "保存中…");
    try {
      // 占位模型名：供应商制下模型从弹窗「获取模型」勾选，这里只登记供应商本身
      const result = await api("/auth/models/custom", { method: "POST", body: JSON.stringify({
        family: document.getElementById("cm-family").value.trim(),
        alias: document.getElementById("cm-alias").value.trim(),
        model: "PLACEHOLDER__PENDING",
        uri: document.getElementById("cm-uri").value.trim(),
        apiKey: document.getElementById("cm-key").value,
      }) });
      await loadChatSettings();
      state.settingsLoaded = true;
      state.settingsAgent = state.agent;
      await renderModelsTab();
      // 不切到刚建好的占位条目：它还没有模型名，model_provider 指过去内核会报
      // "model_provider entry with no 'model' set"。等客户在「模型」弹窗里
      // 勾选了具体模型，save-multi 会自动把当前对话模型切到那个可用模型上。
      const current = state.modelProvider;
      if (!current || current === "openai.default" || current === "anthropic.default") {
        setStatus("cm-status", "供应商已添加。点它的「模型」按钮获取模型列表并勾选，勾完即可直接对话。");
      } else {
        setStatus("cm-status", result.stream_adapted
          ? `已保存，并自动接入流式适配（${result.stream_detail || "只收流式的上游已自动处理"}）`
          : "供应商已添加。点它的「模型」按钮获取模型列表并勾选。");
      }
    } catch (error) { setStatus("cm-status", `失败：${error.message}`); }
  };
  document.getElementById("open-group-overlay").onclick = () => {
    // 同一 model+uri 可能登记了多个别名（历史 save-multi 重复），分组弹窗里只留一个：
    // 优先保留当前对话选中的那个 ref，否则留字典序最小的，与对话页选择器去重口径一致。
    const seen = new Map();
    for (const provider of providers.values()) {
      for (const m of provider.models) {
        const dupKey = `${m.model}|${m.uri || ""}`;
        const existing = seen.get(dupKey);
        if (existing) {
          const prefer = (m.value === state.modelProvider) !== (existing.value === state.modelProvider)
            ? (m.value === state.modelProvider ? m : existing)
            : (m.value < existing.value ? m : existing);
          seen.set(dupKey, prefer);
        } else {
          seen.set(dupKey, m);
        }
      }
    }
    const allModels = [...seen.values()].map((m) => ({ ...m, providerName: [...providers.values()].find((p) => p.models.includes(m))?.name || "" }));
    openGroupOverlay(allModels, groups, async () => { await loadChatSettings(); await renderModelsTab(); });
  };
  // 供应商勾选 = 启停旗下全部模型：勾上把每个成员 ref 加进勾选清单，取消就整批移除
  document.querySelectorAll("[data-toggle-provider]").forEach((checkbox) => {
    checkbox.onchange = async () => {
      checkbox.disabled = true;
      const provider = providers.get(checkbox.dataset.toggleProvider);
      const memberRefs = (provider?.models || []).map((m) => m.value);
      try {
        const prefs = await api("/auth/models/status?agent=" + encodeURIComponent(state.agent));
        const checked = new Set(prefs.checked || []);
        if (checkbox.checked) memberRefs.forEach((ref) => checked.add(ref));
        else memberRefs.forEach((ref) => checked.delete(ref));
        // 没有成员模型的供应商本身也记进勾选清单，代表「这家供应商启用」
        if (checkbox.checked) checked.add(checkbox.dataset.toggleProvider);
        else checked.delete(checkbox.dataset.toggleProvider);
        await api("/auth/models/toggle-batch", { method: "POST", body: JSON.stringify({
          agent: state.agent, checked: [...checked],
        }) });
        await loadChatSettings();
      } catch (error) {
        checkbox.checked = !checkbox.checked;
        alert(`保存勾选失败：${error.message}`);
      } finally {
        checkbox.disabled = false;
      }
    };
  });
  document.querySelectorAll("[data-toggle-model]").forEach((checkbox) => {
    checkbox.onchange = async () => {
      checkbox.disabled = true;
      try {
        await api("/auth/models/toggle", { method: "POST", body: JSON.stringify({
          value: checkbox.dataset.toggleModel, checked: checkbox.checked, agent: state.agent,
        }) });
        await loadChatSettings();
      } catch (error) {
        checkbox.checked = !checkbox.checked;
        alert(`保存勾选失败：${error.message}`);
      } finally {
        checkbox.disabled = false;
      }
    };
  });
  document.querySelectorAll("[data-manage-model]").forEach((button) => {
    button.onclick = (event) => {
      event.preventDefault();
      const value = button.dataset.manageModel;
      const row = pickRows.find((item) => item.value === value);
      if (!row) return;
      openModelManageOverlay(value, row, () => { loadChatSettings(); renderModelsTab(); });
    };
  });
  let editingRef = "";
  document.querySelectorAll("[data-edit-model]").forEach((button) => {
    button.onclick = (event) => {
      event.preventDefault();
      const value = button.dataset.editModel;
      const [family, alias] = value.split(".");
      editingRef = value;
      const card = document.getElementById("edit-model-card");
      card.hidden = false;
      document.getElementById("em-ref").textContent = value;
      document.getElementById("em-family").value = `${family} / ${alias}`;
      document.getElementById("em-uri").value = button.dataset.uri || "";
      document.getElementById("em-key").value = "";
      setStatus("em-status", "");
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
      document.getElementById("em-uri").focus();
    };
  });
  const editForm = document.getElementById("edit-model-form");
  if (editForm) {
    editForm.onsubmit = async (event) => {
      event.preventDefault();
      if (!editingRef) return;
      const [family, alias] = editingRef.split(".");
      setStatus("em-status", "保存中…");
      try {
        await api("/auth/models/custom", { method: "POST", body: JSON.stringify({
          family, alias, existing: editingRef, update: true,
          model: "PLACEHOLDER__PENDING",
          uri: document.getElementById("em-uri").value.trim(),
          apiKey: document.getElementById("em-key").value,
        }) });
        await loadChatSettings();
        await renderModelsTab();
        setStatus("em-status", "");
      } catch (error) { setStatus("em-status", `失败：${error.message}`); }
    };
  }
  const editCancel = document.getElementById("em-cancel");
  if (editCancel) editCancel.onclick = () => { document.getElementById("edit-model-card").hidden = true; editingRef = ""; };
  document.querySelectorAll("[data-remove-model]").forEach((button) => {
    button.onclick = async (event) => {
      event.preventDefault();
      const value = button.dataset.removeModel;
      const isCurrent = value === state.modelProvider;
      const message = isCurrent
        ? `删除自定义模型 ${value}？它正在被当前对话使用，所有引用它的成员会自动切到系统默认模型。`
        : `删除自定义模型 ${value}？如果后台成员正在使用它，也会自动切到系统默认模型。`;
      if (!confirm(message)) return;
      try {
        await api("/auth/models/custom", { method: "DELETE", body: JSON.stringify({
          value, agent: state.agent, ...(isCurrent ? { fallback: "openai.default" } : {}),
        }) });
        await loadChatSettings();
        await renderModelsTab();
      } catch (error) { alert(`删除失败：${error.message}`); }
    };
  });
}

window.addEventListener("beforeunload", disconnect);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  const ws = state.ws;
  if (state.page === "conversation" && state.sessionId && (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING)) {
    connectChat({ keepTimers: state.busy });
  }
  if (state.page === "conversation") resumeInFlightTurn();
});
document.addEventListener("click", (event) => {
  const menu = document.getElementById("upload-menu");
  if (menu && !menu.hidden && !event.target.closest("#upload-menu") && !event.target.closest("#upload-file-btn")) menu.hidden = true;
});
renderApp();
